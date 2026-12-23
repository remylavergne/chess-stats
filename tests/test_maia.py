"""Unit tests for chessstats.maia: worker invocation, pending selection,
worker-protocol handling, cache writes/reads, and the CLI entry point.

All subprocesses are faked; no Maia/torch runtime or network is touched.
"""
from __future__ import annotations

import json
import subprocess
from types import SimpleNamespace

import pytest

from chessstats import fairplay, maia
from chessstats.db import open_db


# --------------------------------------------------------------- DB helpers

def _base_db(tmp_path):
    """Real schema DB on tmp_path with the mirrored policy + an eval run."""
    conn = open_db(tmp_path / "maia.sqlite")
    conn.execute(
        "INSERT INTO label_policy (id, name, definition, definition_hash,"
        " created_utc) VALUES (1, ?, '{}', 'h1', 0)", (maia.POLICY,))
    conn.execute(
        "INSERT INTO eval_run (id, provider, engine_name, engine_version,"
        " params, params_hash, started_utc, status)"
        " VALUES (1, 'stockfish', 'Stockfish', '17', '{}', 'eh', 0, 'complete')")
    conn.commit()
    return conn


def _add_game(conn, gid=1, *, rules="chess", wr=1000, br=1200):
    conn.execute(
        "INSERT OR IGNORE INTO game (id, source, source_game_id, rules,"
        " start_utc, result) VALUES (?, 'lichess', ?, ?, 0, 'white')",
        (gid, f"g{gid}", rules))
    for color, player_id, rating in (("white", gid * 100, wr),
                                     ("black", gid * 100 + 1, br)):
        conn.execute(
            "INSERT OR IGNORE INTO player (id, name, kind)"
            " VALUES (?, ?, 'opponent')", (player_id, f"p{player_id}"))
        conn.execute(
            "INSERT OR IGNORE INTO game_player"
            " (game_id, player_id, color, rating) VALUES (?, ?, ?, ?)",
            (gid, player_id, color, rating))


def _add_position(conn, pid, piece_count=20):
    conn.execute(
        "INSERT OR IGNORE INTO position"
        " (id, fen, hash64, is_start, piece_count) VALUES (?, ?, ?, 0, ?)",
        (pid, f"fen-{pid}", pid, piece_count))


def _add_move(conn, mid, gid, ply, pid, *, piece_count=20):
    _add_position(conn, pid, piece_count)
    next_pid = pid + 100000
    _add_position(conn, next_pid, piece_count)
    conn.execute(
        "INSERT OR IGNORE INTO move (id, game_id, ply, san, uci, piece,"
        " from_sq, to_sq, played_position_id, next_position_id)"
        " VALUES (?, ?, ?, 'e4', 'e2e4', 'p', 'e2', 'e4', ?, ?)",
        (mid, gid, ply, pid, next_pid))


def _add_label(conn, mid, *, wc_before=0.5, is_only_move=0, policy_id=1):
    conn.execute(
        "INSERT OR IGNORE INTO move_label (move_id, eval_run_id, policy_id,"
        " label, cp_loss, wc_before, wc_after, wc_loss, is_only_move)"
        " VALUES (?, 1, ?, 'good', 0, ?, ?, 0, ?)",
        (mid, policy_id, wc_before, wc_before, is_only_move))


def _add_candidate(conn, pid, *, gid=1, ply=0, mid=None, piece_count=20,
                   wc_before=0.5, is_only_move=0, policy_id=1):
    _add_game(conn, gid)
    _add_move(conn, mid or pid, gid, ply, pid, piece_count=piece_count)
    _add_label(conn, mid or pid, wc_before=wc_before,
               is_only_move=is_only_move, policy_id=policy_id)


def _bulk_candidates(conn, n):
    """Insert n distinct candidates efficiently (game 1, alternating colors)."""
    _add_game(conn, 1)
    positions = [(i, f"fen-{i}", i, 0, 20) for i in range(1, n + 1)]
    positions += [(100000 + i, f"fen-{100000 + i}", 100000 + i, 0, 20)
                  for i in range(1, n + 1)]
    conn.executemany(
        "INSERT INTO position (id, fen, hash64, is_start, piece_count)"
        " VALUES (?, ?, ?, ?, ?)", positions)
    moves = [(i, 1, i - 1, f"e4-{i}", "e2e4", "p", "e2", "e4",
              i, 100000 + i) for i in range(1, n + 1)]
    conn.executemany(
        "INSERT INTO move (id, game_id, ply, san, uci, piece, from_sq, to_sq,"
        " played_position_id, next_position_id)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", moves)
    labels = [(i, 1, 1, "good", 0.0, 0.5, 0.5, 0.0, 0)
              for i in range(1, n + 1)]
    conn.executemany(
        "INSERT INTO move_label (move_id, eval_run_id, policy_id, label,"
        " cp_loss, wc_before, wc_after, wc_loss, is_only_move)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", labels)
    conn.commit()


# --------------------------------------------------------- fake worker proc

class FakeStdin:
    def __init__(self, proc):
        self.proc = proc
        self.closed = False

    def write(self, line):
        self.proc.handle_write(line)

    def flush(self):
        pass

    def close(self):
        self.closed = True
        if self.proc.close_error:
            raise BrokenPipeError("close failed")


class FakeStdout:
    def __init__(self, proc):
        self.proc = proc

    def readline(self):
        q = self.proc.output
        return q.pop(0) if q else ""


class FakeProc:
    """One fake `maia_worker.py` process with a queue of stdout responses."""

    def __init__(self, behavior=None, *, close_error=False,
                 terminate_error=False, wait_error=False, kill_error=False):
        self.behavior = behavior
        self.close_error = close_error
        self.terminate_error = terminate_error
        self.wait_error = wait_error
        self.kill_error = kill_error
        self.requests = []
        self.output = []
        self.terminated = False
        self.killed = False
        self.waited = False
        self.stdin = FakeStdin(self)
        self.stdout = FakeStdout(self)

    def handle_write(self, line):
        req = json.loads(line)
        self.requests.append(req)
        if self.behavior is None:
            resp = json.dumps({"id": req["id"], "top1": "e2e4",
                               "top1_prob": 0.5,
                               "top3": "e2e4 d2d4 g1f3"})
        else:
            resp = self.behavior(req)
        self.output.append("" if resp is None else resp)

    def terminate(self):
        self.terminated = True
        if self.terminate_error:
            raise OSError("terminate failed")

    def wait(self, timeout=None):
        self.waited = True
        if self.wait_error:
            raise subprocess.TimeoutExpired("worker", timeout)
        return 0

    def kill(self):
        self.killed = True
        if self.kill_error:
            raise OSError("kill failed")


def _install_worker(monkeypatch, behavior=None, **proc_kwargs):
    calls = []

    def fake_popen(cmd, **kwargs):
        proc = FakeProc(behavior, **proc_kwargs)
        calls.append((cmd, kwargs, proc))
        return proc

    monkeypatch.setattr(maia.subprocess, "Popen", fake_popen)
    monkeypatch.setenv(maia.ENV_PYTHON, "/fake/maia-python")
    return calls


# ------------------------------------------------------------- basic helpers

def test_python_cmd_env_set_unset_empty(monkeypatch):
    monkeypatch.delenv(maia.ENV_PYTHON, raising=False)
    assert maia.python_cmd() is None
    monkeypatch.setenv(maia.ENV_PYTHON, "/opt/maia/python")
    assert maia.python_cmd() == "/opt/maia/python"
    monkeypatch.setenv(maia.ENV_PYTHON, "")
    assert maia.python_cmd() is None


def test_worker_script_points_at_scripts_dir():
    p = maia.worker_script()
    assert p.name == "maia_worker.py"
    assert p.parent.name == "scripts"
    assert p.is_file()


def test_available_false_without_python(monkeypatch):
    monkeypatch.delenv(maia.ENV_PYTHON, raising=False)

    def boom(*a, **kw):
        raise AssertionError("must not run subprocess without python")

    monkeypatch.setattr(maia.subprocess, "run", boom)
    assert maia.available() is False


def test_available_checks_import_via_worker(monkeypatch):
    monkeypatch.setenv(maia.ENV_PYTHON, "/x/python")
    seen = []

    def fake_run(cmd, **kw):
        seen.append((cmd, kw))
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(maia.subprocess, "run", fake_run)
    assert maia.available() is True
    cmd, kw = seen[0]
    assert cmd == ["/x/python", str(maia.worker_script()), "--check"]
    assert kw["capture_output"] is True and kw["text"] is True
    assert kw["timeout"] == 120


def test_available_false_when_check_fails(monkeypatch):
    monkeypatch.setenv(maia.ENV_PYTHON, "/x/python")
    monkeypatch.setattr(
        maia.subprocess, "run",
        lambda cmd, **kw: SimpleNamespace(returncode=1))
    assert maia.available() is False


def test_available_false_when_subprocess_raises(monkeypatch):
    monkeypatch.setenv(maia.ENV_PYTHON, "/x/python")

    def boom(cmd, **kw):
        raise FileNotFoundError("missing interpreter")

    monkeypatch.setattr(maia.subprocess, "run", boom)
    assert maia.available() is False


# -------------------------------------------------------------- pending()

def test_pending_empty_without_policy(tmp_path):
    conn = open_db(tmp_path / "nopol.sqlite")
    assert maia.pending(conn) == []


def test_pending_filters_windows_and_piece_count(tmp_path):
    conn = _base_db(tmp_path)
    # eligible white-to-move: ratings 1000 (mover) / 1200 (opponent)
    _add_candidate(conn, 1, ply=0)
    # eligible black-to-move: mover rating 1200, opponent 1000
    _add_candidate(conn, 2, ply=1)
    # contested-window boundaries are inclusive
    _add_candidate(conn, 3, ply=2, wc_before=0.10)
    _add_candidate(conn, 4, ply=3, wc_before=0.90)
    # outside contested window
    _add_candidate(conn, 5, ply=4, wc_before=0.09)
    _add_candidate(conn, 6, ply=5, wc_before=0.91)
    # midgame window: piece_count < 28
    _add_candidate(conn, 7, ply=6, piece_count=27)
    _add_candidate(conn, 8, ply=7, piece_count=28)
    # forced moves are excluded
    _add_candidate(conn, 9, ply=8, is_only_move=1)
    # non-chess games are excluded
    _add_candidate(conn, 10, gid=2, ply=0, policy_id=1)
    conn.execute("UPDATE game SET rules='chess960' WHERE id=2")
    conn.commit()
    conn.commit()

    got = maia.pending(conn)
    ids = {r[0] for r in got}
    assert ids == {1, 2, 3, 4, 7}
    by_id = {r[0]: r for r in got}
    assert by_id[1] == (1, "fen-1", 1000, 1200)
    assert by_id[2] == (2, "fen-2", 1200, 1000)


def test_pending_rating_fallbacks_and_missing_rating(tmp_path):
    conn = _base_db(tmp_path)
    _add_game(conn, 1, wr=None, br=1500)
    _add_move(conn, 1, 1, 0, 1)
    _add_label(conn, 1)
    _add_game(conn, 2, wr=1400, br=None)
    _add_move(conn, 2, 2, 0, 2)
    _add_label(conn, 2)
    _add_game(conn, 3, wr=None, br=None)
    _add_move(conn, 3, 3, 0, 3)
    _add_label(conn, 3)

    got = maia.pending(conn)
    assert got == [(1, "fen-1", 1500, 1500), (2, "fen-2", 1400, 1400)]


def test_pending_skips_existing_cache_rows_and_other_models(tmp_path):
    conn = _base_db(tmp_path)
    _add_candidate(conn, 1, ply=0)
    _add_candidate(conn, 2, ply=1)
    conn.execute(
        "INSERT INTO maia_move (position_id, model, self_elo, oppo_elo,"
        " top1_uci, created_utc) VALUES (1, ?, 1000, 1200, 'e2e4', 0)",
        (maia.MODEL,))
    # a different model does not satisfy the cache key
    conn.execute(
        "INSERT INTO maia_move (position_id, model, self_elo, oppo_elo,"
        " top1_uci, created_utc) VALUES (2, 'other-model', 1200, 1000,"
        " 'e2e4', 0)")
    conn.commit()
    assert [r[0] for r in maia.pending(conn)] == [2]


def test_pending_limit_and_game_ids(tmp_path):
    conn = _base_db(tmp_path)
    _add_candidate(conn, 1, gid=1, ply=0)
    _add_candidate(conn, 2, gid=1, ply=1)
    _add_candidate(conn, 3, gid=2, ply=0)
    assert len(maia.pending(conn, limit=2)) == 2
    assert maia.pending(conn, limit=2) == maia.pending(conn)[:2]
    only_g2 = maia.pending(conn, game_ids=[2])
    assert [r[0] for r in only_g2] == [3]


# --------------------------------------------------------------- status()

def test_status_counts_candidates_and_predictions(tmp_path, monkeypatch):
    conn = _base_db(tmp_path)
    _add_candidate(conn, 1, gid=1, ply=0)
    _add_candidate(conn, 2, gid=1, ply=1)
    _add_candidate(conn, 3, gid=1, ply=2, wc_before=0.02)  # not a candidate

    monkeypatch.delenv(maia.ENV_PYTHON, raising=False)
    monkeypatch.setattr(maia, "available", lambda: False)
    st = maia.status(conn)
    assert st == {"model": maia.MODEL, "python": False, "available": False,
                  "candidate_keys": 2, "predicted": 0}

    conn.execute(
        "INSERT INTO maia_move (position_id, model, self_elo, oppo_elo,"
        " top1_uci, created_utc) VALUES (1, ?, 1000, 1200, 'e2e4', 0)",
        (maia.MODEL,))
    conn.commit()
    monkeypatch.setenv(maia.ENV_PYTHON, "/x/python")
    monkeypatch.setattr(maia, "available", lambda: True)
    st2 = maia.status(conn)
    assert st2["python"] is True and st2["available"] is True
    assert st2["candidate_keys"] == 2 and st2["predicted"] == 1


def test_status_without_policy(tmp_path, monkeypatch):
    conn = open_db(tmp_path / "nopol.sqlite")
    monkeypatch.delenv(maia.ENV_PYTHON, raising=False)
    monkeypatch.setattr(maia, "available", lambda: False)
    assert maia.status(conn)["candidate_keys"] == 0
    assert maia.status(conn)["predicted"] == 0


# ------------------------------------------------------- run_predictions()

def test_run_predictions_requires_python(tmp_path, monkeypatch):
    conn = _base_db(tmp_path)
    monkeypatch.delenv(maia.ENV_PYTHON, raising=False)
    res = maia.run_predictions(conn)
    assert res["pending"] == 0 and res["written"] == 0 and res["failed"] == 0
    assert maia.ENV_PYTHON in res["error"]


def test_run_predictions_nothing_pending_spawns_nothing(tmp_path,
                                                       monkeypatch):
    conn = _base_db(tmp_path)
    monkeypatch.setenv(maia.ENV_PYTHON, "/fake/python")

    def boom(*a, **kw):
        raise AssertionError("no worker should be spawned without pending keys")

    monkeypatch.setattr(maia.subprocess, "Popen", boom)
    assert maia.run_predictions(conn) == {"pending": 0, "written": 0,
                                         "failed": 0}


def test_run_predictions_success_writes_cache_and_attaches(tmp_path,
                                                           monkeypatch):
    conn = _base_db(tmp_path)
    _add_candidate(conn, 1, gid=1, ply=0)
    _add_candidate(conn, 2, gid=1, ply=1)
    calls = _install_worker(monkeypatch)

    res = maia.run_predictions(conn, workers=2)
    assert res == {"pending": 2, "written": 2, "failed": 0}
    assert len(calls) == 2
    cmd, kw, _proc = calls[0]
    assert cmd == ["/fake/maia-python", str(maia.worker_script())]
    assert kw["text"] is True and kw["bufsize"] == 1
    assert kw["stderr"] == subprocess.DEVNULL

    rows = conn.execute(
        "SELECT position_id, model, self_elo, oppo_elo, top1_uci, top1_prob,"
        " top3_uci, created_utc FROM maia_move ORDER BY position_id").fetchall()
    assert len(rows) == 2
    assert (rows[0]["position_id"], rows[0]["model"], rows[0]["self_elo"],
            rows[0]["oppo_elo"], rows[0]["top1_uci"], rows[0]["top1_prob"],
            rows[0]["top3_uci"]) == (
        1, maia.MODEL, 1000, 1200, "e2e4", 0.5, "e2e4 d2d4 g1f3")
    assert isinstance(rows[0]["created_utc"], int)
    assert rows[0]["created_utc"] > 0
    assert maia.pending(conn) == []

    # fair-play reads the same cache key using the slot's rating pair
    slots = {(1, "white"): [{"pid": 1}], (1, "black"): [{"pid": 2}]}
    fairplay._attach_maia(conn, slots)
    assert slots[(1, "white")][0]["maia_top1"] == "e2e4"
    assert slots[(1, "black")][0]["maia_top1"] == "e2e4"


def test_run_predictions_worker_error_object(tmp_path, monkeypatch):
    conn = _base_db(tmp_path)
    _add_candidate(conn, 1, gid=1, ply=0)
    _install_worker(
        monkeypatch,
        behavior=lambda req: json.dumps({"id": req["id"], "error": "game over"}))
    assert maia.run_predictions(conn, workers=1) == {
        "pending": 1, "written": 0, "failed": 1}
    assert conn.execute("SELECT COUNT(*) FROM maia_move").fetchone()[0] == 0


def test_run_predictions_malformed_json(tmp_path, monkeypatch):
    conn = _base_db(tmp_path)
    _add_candidate(conn, 1, gid=1, ply=0)
    _install_worker(monkeypatch, behavior=lambda req: "not-json")
    assert maia.run_predictions(conn, workers=1) == {
        "pending": 1, "written": 0, "failed": 1}
    assert conn.execute("SELECT COUNT(*) FROM maia_move").fetchone()[0] == 0


def test_run_predictions_crash_without_response(tmp_path, monkeypatch):
    conn = _base_db(tmp_path)
    _add_candidate(conn, 1, gid=1, ply=0)
    calls = _install_worker(monkeypatch, behavior=lambda req: None)
    assert maia.run_predictions(conn, workers=1) == {
        "pending": 1, "written": 0, "failed": 1}
    assert calls[0][2].terminated is True


def test_run_predictions_broken_pipe_counts_failure(tmp_path, monkeypatch):
    conn = _base_db(tmp_path)
    _add_candidate(conn, 1, gid=1, ply=0)

    def broken(req):
        raise BrokenPipeError("closed")

    _install_worker(monkeypatch, behavior=broken)
    assert maia.run_predictions(conn, workers=1) == {
        "pending": 1, "written": 0, "failed": 1}


def test_run_predictions_protocol_optional_fields_and_close_error(tmp_path,
                                                                 monkeypatch):
    conn = _base_db(tmp_path)
    _add_candidate(conn, 1, gid=1, ply=0)

    def minimal(req):
        return json.dumps({"id": req["id"], "top1": "g1f3"})

    _install_worker(monkeypatch, behavior=minimal, close_error=True)
    assert maia.run_predictions(conn, workers=1) == {
        "pending": 1, "written": 1, "failed": 0}
    row = conn.execute(
        "SELECT top1_uci, top1_prob, top3_uci FROM maia_move").fetchone()
    assert tuple(row) == ("g1f3", None, None)


def test_run_predictions_worker_timeout_kills(tmp_path, monkeypatch):
    conn = _base_db(tmp_path)
    _add_candidate(conn, 1, gid=1, ply=0)
    calls = _install_worker(monkeypatch, wait_error=True, kill_error=True)
    assert maia.run_predictions(conn, workers=1) == {
        "pending": 1, "written": 1, "failed": 0}
    proc = calls[0][2]
    assert proc.terminated is True and proc.killed is True


def test_run_predictions_terminate_error_falls_back_to_kill(tmp_path,
                                                             monkeypatch):
    conn = _base_db(tmp_path)
    _add_candidate(conn, 1, gid=1, ply=0)
    calls = _install_worker(monkeypatch, terminate_error=True)
    assert maia.run_predictions(conn, workers=1)["written"] == 1
    assert calls[0][2].killed is True


def test_run_predictions_duplicate_keys_last_wins(tmp_path, monkeypatch):
    conn = _base_db(tmp_path)
    _add_candidate(conn, 1, gid=1, ply=0)
    conn.execute(
        "INSERT INTO maia_move (position_id, model, self_elo, oppo_elo,"
        " top1_uci, created_utc) VALUES (1, ?, 1000, 1200, 'old-move', 0)",
        (maia.MODEL,))
    conn.commit()
    keys = [(1, "fen-1", 1000, 1200), (1, "fen-1", 1000, 1200)]
    monkeypatch.setattr(maia, "pending", lambda *a, **kw: list(keys))
    _install_worker(monkeypatch)
    res = maia.run_predictions(conn, workers=1)
    assert res == {"pending": 2, "written": 2, "failed": 0}
    rows = conn.execute(
        "SELECT top1_uci FROM maia_move WHERE position_id=1").fetchall()
    assert len(rows) == 1 and rows[0]["top1_uci"] == "e2e4"


def test_run_predictions_progress_callback_every_2000(tmp_path, monkeypatch):
    conn = _base_db(tmp_path)
    _bulk_candidates(conn, 2000)
    _install_worker(monkeypatch)
    messages = []
    res = maia.run_predictions(conn, workers=1, progress=messages.append)
    assert res == {"pending": 2000, "written": 2000, "failed": 0}
    assert len(messages) == 1
    assert "2000/2000" in messages[0]
    assert messages[0].endswith("s)")


# ---------------------------------------------------- ensure_predictions()

def test_ensure_predictions_disabled_returns_none(tmp_path, monkeypatch):
    conn = _base_db(tmp_path)
    monkeypatch.delenv(maia.ENV_PYTHON, raising=False)
    assert maia.ensure_predictions(conn, [1]) is None


def test_ensure_predictions_nothing_pending(tmp_path, monkeypatch):
    conn = _base_db(tmp_path)
    monkeypatch.setenv(maia.ENV_PYTHON, "/fake/python")

    def boom(*a, **kw):
        raise AssertionError("no worker should run when nothing is pending")

    monkeypatch.setattr(maia.subprocess, "Popen", boom)
    assert maia.ensure_predictions(conn) == {"pending": 0, "written": 0,
                                             "failed": 0}


def test_ensure_predictions_runs_and_stores(tmp_path, monkeypatch):
    conn = _base_db(tmp_path)
    _add_candidate(conn, 1, gid=1, ply=0)
    calls = _install_worker(monkeypatch)
    res = maia.ensure_predictions(conn, [1])
    assert res == {"pending": 1, "written": 1, "failed": 0}
    assert len(calls) == 1
    assert conn.execute("SELECT COUNT(*) FROM maia_move").fetchone()[0] == 1


def test_ensure_predictions_passes_workers_and_game_ids(tmp_path, monkeypatch):
    conn = _base_db(tmp_path)
    monkeypatch.setenv(maia.ENV_PYTHON, "/fake/python")
    seen = {}

    def fake_run(conn_, **kwargs):
        seen.update(kwargs)
        return {"pending": 1, "written": 1, "failed": 0}

    monkeypatch.setattr(maia, "run_predictions", fake_run)
    assert maia.ensure_predictions(conn, [4, 5]) == {
        "pending": 1, "written": 1, "failed": 0}
    assert seen["workers"] == 4
    assert seen["game_ids"] == [4, 5]


def test_ensure_predictions_swallows_exceptions(tmp_path, monkeypatch):
    conn = _base_db(tmp_path)
    monkeypatch.setenv(maia.ENV_PYTHON, "/fake/python")

    def boom(*a, **kw):
        raise RuntimeError("worker failed")

    monkeypatch.setattr(maia, "run_predictions", boom)
    assert maia.ensure_predictions(conn, [1]) is None


# --------------------------------------------------------------- _main CLI

def test_main_status_prints_json(tmp_path, monkeypatch, capsys):
    db_path = tmp_path / "cli.sqlite"
    conn = open_db(db_path)
    conn.execute(
        "INSERT INTO label_policy (id, name, definition, definition_hash,"
        " created_utc) VALUES (1, ?, '{}', 'h1', 0)", (maia.POLICY,))
    conn.execute(
        "INSERT INTO eval_run (id, provider, params, params_hash,"
        " started_utc, status)"
        " VALUES (1, 'stockfish', '{}', 'eh', 0, 'complete')")
    _add_candidate(conn, 1, gid=1, ply=0)
    conn.commit()
    conn.close()

    monkeypatch.delenv(maia.ENV_PYTHON, raising=False)
    monkeypatch.setattr(
        "sys.argv", ["maia", "--db", str(db_path), "--status"])
    maia._main()
    out = capsys.readouterr().out
    payload = json.loads(out)
    assert payload["model"] == maia.MODEL
    assert payload["available"] is False
    assert payload["candidate_keys"] == 1
    assert payload["predicted"] == 0


def test_main_backfill_requires_available_runtime(tmp_path, monkeypatch,
                                                  capsys):
    db_path = tmp_path / "cli.sqlite"
    conn = open_db(db_path)
    conn.close()
    monkeypatch.delenv(maia.ENV_PYTHON, raising=False)
    monkeypatch.setattr(
        "sys.argv", ["maia", "--db", str(db_path)])
    with pytest.raises(SystemExit) as exc:
        maia._main()
    assert maia.ENV_PYTHON in str(exc.value)
    assert "docs/fairplay.md" in str(exc.value)


def test_main_backfill_runs_predictions(tmp_path, monkeypatch, capsys):
    db_path = tmp_path / "cli.sqlite"
    conn = open_db(db_path)
    conn.execute(
        "INSERT INTO label_policy (id, name, definition, definition_hash,"
        " created_utc) VALUES (1, ?, '{}', 'h1', 0)", (maia.POLICY,))
    conn.execute(
        "INSERT INTO eval_run (id, provider, params, params_hash,"
        " started_utc, status)"
        " VALUES (1, 'stockfish', '{}', 'eh', 0, 'complete')")
    _add_candidate(conn, 1, gid=1, ply=0)
    conn.commit()
    conn.close()

    monkeypatch.delenv(maia.ENV_PYTHON, raising=False)
    monkeypatch.setattr(maia, "available", lambda: True)
    seen = {}

    def fake_run(conn_, **kwargs):
        seen["conn"] = conn_
        seen.update(kwargs)
        return {"pending": 1, "written": 1, "failed": 0}

    monkeypatch.setattr(maia, "run_predictions", fake_run)
    monkeypatch.setattr(
        "sys.argv",
        ["maia", "--db", str(db_path), "--workers", "3", "--limit", "2"])
    maia._main()
    out = capsys.readouterr().out
    assert "1 candidate keys" in out
    assert "0 already predicted" in out
    assert "maia: done {'pending': 1, 'written': 1, 'failed': 0}" in out
    assert seen["workers"] == 3 and seen["limit"] == 2
    assert callable(seen["progress"])
    assert seen["conn"] is not None
