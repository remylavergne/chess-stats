"""Cheat-simulator bench for the Chess Vision extension (2026-12-23).

Tool studied: Chrome Web Store id `endcogcpeccopgncncncmkcpjdbdpmlh`
("Chess Vision - Stockfish Engine & Move Assistant", v2.0.2). CRX downloaded
and unpacked read-only in /tmp/cv-ext/src (never installed). Its policy,
straight from content.js:
  * runs in the MAIN world on chess.com game pages; reads the position with
    `game.getFEN()` -> the FULL FEN (castling + en-passant kept, unlike
    chesscheat's stripped FEN);
  * default engine mode "cloud": POST chess-api.com/v1 (Stockfish 18),
    depth = min(settings.depth, 18) with default depth 18, MultiPV 1;
  * fallback / local mode: bundled Stockfish asm.js, `go depth 18`
    (maxDepth 25), Hash 16 MB, Skill Level 20, Move Overhead 30,
    Minimum Thinking Time 20, Contempt 24;
  * `autoMove` is TRUE by default: it plays the best move itself through
    `game.move(...)` as soon as the engine answers (minDelay/maxDelay
    default 0 -> no humanisation);
  * optional knobs: minDelay/maxDelay random delays, limit-strength + Elo
    (default off), skill level, depth, searchMoves, auto-queue.
So the bench replays "engine best move at depth 18 on the full FEN,
instant" on positions from the USER'S OWN games (player.kind='self',
rapid/blitz, judgeable slots) and feeds the simulated slots through the
real fair-play scoring (strict + loose, cheat fractions 25/50/75/100 %).

Read-only: the DB is opened with `mode=ro`; nothing is written to it.
Run from the repo root:
  PYTHONPATH=src .venv/bin/python scripts/cheat_vision_bench.py --slots 60
"""
from __future__ import annotations

import argparse
import collections
import json
import random
import sqlite3
import statistics
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import chess

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from chessstats import fairplay  # noqa: E402
from chessstats.engine.stockfish import DEFAULT_PATH, StockfishPool  # noqa: E402
from chessstats.labeling import ChessComLikeV2  # noqa: E402

POLICY = "chesscom_like_v2"
TOOL_DEPTH = 18      # extension default depth (cloud SF18 / local go depth 18)
AFTER_DEPTH = 16     # label-pipeline depth for the after-position eval
FRACTIONS = (0.25, 0.5, 0.75, 1.0)
FLAG_LEVELS = ("watch", "suspicious", "highly_suspicious")
SUSP_LEVELS = ("suspicious", "highly_suspicious")


def ro_connect(path: str) -> sqlite3.Connection:
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


# --------------------------------------------------------------- sampling

def self_slots(conn, stats, classes=("rapid", "blitz")):
    """The user's own judgeable slots (ratings + a perfect_rate)."""
    self_ids = [r[0] for r in conn.execute(
        "SELECT id FROM player WHERE kind='self'")]
    q = ",".join("?" * len(self_ids))
    rows = conn.execute(
        f"""SELECT gp.game_id AS gid, gp.color, gp.rating, g.start_utc,
                   g.time_class
            FROM game_player gp JOIN game g ON g.id=gp.game_id
            WHERE gp.player_id IN ({q}) AND g.rules='chess'
              AND g.is_reference = 0
            ORDER BY g.start_utc DESC""", self_ids).fetchall()
    out: list[tuple[tuple[int, str], int]] = []
    for r in rows:
        key = (r["gid"], r["color"])
        st = stats.get(key)
        if (st and st.get("perfect_rate") is not None
                and r["rating"] is not None
                and r["time_class"] in classes):
            out.append((key, r["rating"]))
    return out


# ------------------------------------------------------------- DB reading

def fetch_slot(conn, pol_id: int, gid: int, color: str) -> list[dict]:
    """The self side's moves in one game, joined to their labels and to
    the labeled run's multipv-1..3 evaluations of every played position."""
    game = conn.execute("SELECT time_class FROM game WHERE id=?", (gid,)).fetchone()
    want_even = 1 if color == "white" else 0
    rows = conn.execute(
        """SELECT m.id AS mid, m.ply, m.uci, m.played_position_id AS pid,
                  pp.piece_count, pp.fen, ml.eval_run_id AS run, m.clock_ms,
                  ml.wc_before, ml.wc_after, ml.wc_loss, ml.is_only_move
           FROM move m
           JOIN position pp ON pp.id = m.played_position_id
           JOIN move_label ml ON ml.move_id = m.id AND ml.policy_id = ?
           WHERE m.game_id = ? AND (m.ply % 2 = 0) = ?
           ORDER BY m.ply""", (pol_id, gid, want_even)).fetchall()
    ev: dict[tuple[int, int, int], tuple] = {}
    for run in sorted({r["run"] for r in rows}):
        pids = sorted({r["pid"] for r in rows if r["run"] == run})
        q = ",".join("?" * len(pids))
        for e in conn.execute(
                f"""SELECT position_id, multipv, cp, mate_in, pv
                    FROM evaluation
                    WHERE eval_run_id = ? AND position_id IN ({q})""",
                (run, *pids)):
            ev[(run, e["position_id"], e["multipv"])] = (
                e["cp"], e["mate_in"], e["pv"] or "")
    moves = []
    for r in rows:
        d = {"mid": r["mid"], "ply": r["ply"], "uci": r["uci"], "pid": r["pid"],
             "run": r["run"], "fen": r["fen"], "piece_count": r["piece_count"],
             "clock_ms": r["clock_ms"],
             "time_class": game["time_class"], "wc_before": r["wc_before"],
             "wc_after": r["wc_after"], "wc_loss": r["wc_loss"],
             "is_only_move": bool(r["is_only_move"])}
        for mp in (1, 2, 3):
            cp, mate, pv = ev.get((r["run"], r["pid"], mp), (None, None, ""))
            d[f"cp{mp}"], d[f"mate{mp}"], d[f"pv{mp}"] = cp, mate, pv
        moves.append(d)
    return moves


def is_candidate(m: dict) -> bool:
    """The qual filter of fairplay._slot_stats (contested midgame move)."""
    wb = m["wc_before"]
    return (wb is not None
            and fairplay.DECISIVE_DIFF <= wb <= 1 - fairplay.DECISIVE_DIFF
            and m["piece_count"] < 28)


# ------------------------------------------------------- engine time model

def timed_search(fen: str, depth: int = TOOL_DEPTH) -> tuple[float, int] | None:
    """The extension's local engine command: `go depth 18`, Hash 16 MB."""
    p = subprocess.Popen(
        [DEFAULT_PATH], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL, text=True, bufsize=1)
    try:
        assert p.stdin is not None and p.stdout is not None

        def send(cmd: str) -> None:
            p.stdin.write(cmd + "\n")
            p.stdin.flush()

        send("uci")
        for line in p.stdout:
            if line.startswith("uciok"):
                break
        send("setoption name Hash value 16")
        send("setoption name Threads value 1")
        send("setoption name Skill Level value 20")
        send("isready")
        for line in p.stdout:
            if line.strip() == "readyok":
                break
        send(f"position fen {fen}")
        t0 = time.monotonic()
        send(f"go depth {depth}")
        reached = 0
        for line in p.stdout:
            if line.startswith("info"):
                parts = line.split()
                if "depth" in parts:
                    reached = max(reached, int(parts[parts.index("depth") + 1]))
            if line.startswith("bestmove"):
                return time.monotonic() - t0, reached
        return None
    finally:
        try:
            p.kill()
        except Exception:
            pass


def calibrate_time(fens: list[str], workers: int) -> list[tuple[float, int]]:
    with ThreadPoolExecutor(max_workers=max(1, workers)) as ex:
        out = list(ex.map(timed_search, fens))
    return [(t, d) for r in out if r for (t, d) in [r]]


# ------------------------------------------------------------- simulation

def synth_clocks(moves: list[dict], engine_ms: list[float],
                 rng: random.Random, delay_min_ms: float = 0.0,
                 delay_max_ms: float = 0.0) -> None:
    """Each tool move's spend = modelled engine think time + the extension's
    Randomized Delay (minDelay..maxDelay, default 0) + network/play latency
    (the extension auto-plays as soon as the answer arrives)."""
    clock = 3_600_000
    for m in moves:
        spend = (rng.choice(engine_ms) + rng.uniform(200, 1200)
                 + rng.uniform(delay_min_ms, delay_max_ms))
        clock -= int(spend)
        m["clock_ms"] = clock


def variant_moves(base: list[dict], tool: dict[int, dict], frac: float,
                  rng: random.Random) -> list[dict]:
    out = []
    for i, m in enumerate(base):
        d = dict(m)
        if i in tool and (frac >= 1.0 or rng.random() < frac):
            t = tool[i]
            d["uci"] = t["uci"]
            d["wc_after"] = t["wc_after"]
            d["wc_loss"] = t["wc_loss"]
            d["is_only_move"] = t["is_only_move"]
        out.append(d)
    return out


def score_slot(moves: list[dict], rating: int, pool_stats: dict, ref: dict,
               profile: str) -> tuple[str, int, list[dict], dict | None]:
    st = fairplay._slot_stats(moves)
    if st is not None:
        st["rating"] = rating
        st["is_bot"] = False
    prof = fairplay._PROFILES[profile]
    band, bdesc = fairplay._band_ref(pool_stats, rating, ref)
    pts, sigs = fairplay._score(st, band, prof, band_ok=bdesc is not None)
    return fairplay._level(pts, prof, sigs), pts, sigs, st


def honest_levels(stats: dict, ref: dict, profile: str) -> collections.Counter:
    c: collections.Counter = collections.Counter()
    prof = fairplay._PROFILES[profile]
    for st in stats.values():
        if not st:
            c["none"] += 1
            continue
        band, bdesc = fairplay._band_ref(stats, st.get("rating"), ref)
        pts, sigs = fairplay._score(st, band, prof, band_ok=bdesc is not None)
        c[fairplay._level(pts, prof, sigs)] += 1
    return c


def pct(xs, q):
    if not xs:
        return None
    xs = sorted(xs)
    i = min(len(xs) - 1, max(0, int(q * len(xs))))
    return xs[i]


def fmt(x, digits=2):
    return "n/a" if x is None else f"{x:.{digits}f}"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default="var/chessstats.db")
    ap.add_argument("--slots", type=int, default=60,
                    help="most recent judgeable self slots to simulate")
    ap.add_argument("--workers", type=int, default=12)
    ap.add_argument("--seed", type=int, default=20261223)
    ap.add_argument("--time-calib", type=int, default=12,
                    help="positions searched with the extension's local "
                         "engine command to calibrate the clock model")
    ap.add_argument("--delay-min", type=float, default=0.0,
                    help="extension Randomized Delay min (s); its default is 0")
    ap.add_argument("--delay-max", type=float, default=0.0,
                    help="extension Randomized Delay max (s); its default is 0")
    ap.add_argument("--json", default=None, help="write raw results here")
    args = ap.parse_args()

    conn = ro_connect(args.db)
    policy = ChessComLikeV2()
    pol_id = conn.execute("SELECT id FROM label_policy WHERE name=?",
                          (POLICY,)).fetchone()["id"]
    print(f"[1/6] reference class ({POLICY}) ...", flush=True)
    stats, ref = fairplay._compute_ref_stats(conn, POLICY)
    all_self = self_slots(conn, stats)
    chosen = all_self[:args.slots]
    print(f"      {len(all_self)} judgeable self slots; taking the "
          f"{len(chosen)} most recent (ratings "
          f"{min(r for _, r in chosen)}..{max(r for _, r in chosen)})")

    print(f"[2/6] fetching {len(chosen)} slots' moves ...", flush=True)
    slots: dict[tuple[int, str], dict] = {}
    for key, rating in chosen:
        gid, color = key
        slots[key] = {"rating": rating,
                      "moves": fetch_slot(conn, pol_id, gid, color)}

    # every candidate position (full FEN — the extension sends game.getFEN())
    uniq_fens = sorted({m["fen"] for s in slots.values()
                        for m in s["moves"] if is_candidate(m)})
    n_cand = sum(1 for s in slots.values()
                 for m in s["moves"] if is_candidate(m))
    print(f"[3/6] engine: {n_cand} candidate moves, {len(uniq_fens)} unique "
          f"FENs at depth {TOOL_DEPTH} (multipv 1) ...", flush=True)
    pool = StockfishPool(args.workers, hash_mb=128)
    t0 = time.time()
    try:
        tool_eval = pool.evaluate_batch(
            [(fen, TOOL_DEPTH, 1) for fen in uniq_fens], deadline_s=120)
        print(f"      tool search done in {time.time() - t0:.0f}s")

        tool_uci_by_slot: dict[tuple[int, str], list[str | None]] = {}
        after_fens: set[str] = set()
        n_failed, n_illegal = 0, 0
        for key, s in slots.items():
            uc = []
            for m in s["moves"]:
                if not is_candidate(m):
                    uc.append(None)
                    continue
                evs = tool_eval.get((m["fen"], 1))
                uci = evs[0].pv_uci[0] if evs and evs[0].pv_uci else None
                if uci is None:
                    n_failed += 1
                    uc.append(None)
                    continue
                try:
                    b = chess.Board(m["fen"])
                    mv = chess.Move.from_uci(uci)
                    legal = mv in b.legal_moves
                except ValueError:
                    legal = False
                if not legal:
                    n_illegal += 1
                    uc.append(None)
                    continue
                uc.append(uci)
                if uci != m["uci"]:
                    b.push(mv)
                    af = " ".join(b.fen().split()[:4])
                    after_fens.add(af)
            tool_uci_by_slot[key] = uc

        # after-position evaluations: reuse the DB cache when present,
        # engine-evaluate the rest at the label-pipeline depth (multipv 3)
        runs = sorted({m["run"] for s in slots.values()
                       for m in s["moves"]})
        after_eval: dict[str, tuple[int | None, int | None]] = {}
        todo: list[str] = []
        for af in sorted(after_fens):
            row = None
            for run in runs:
                row = conn.execute(
                    """SELECT e.cp, e.mate_in FROM position p
                       JOIN evaluation e ON e.position_id = p.id
                            AND e.multipv = 1
                       WHERE p.fen = ? AND e.eval_run_id = ?""",
                    (af, run)).fetchone()
                if row:
                    break
            if row:
                after_eval[af] = (row["cp"], row["mate_in"])
            else:
                todo.append(af)
        print(f"      after-positions: {len(after_fens)} needed, "
              f"{len(after_fens) - len(todo)} cached in DB, "
              f"{len(todo)} to search (depth {AFTER_DEPTH}, multipv 3)",
              flush=True)
        t1 = time.time()
        if todo:
            aout = pool.evaluate_batch([(f, AFTER_DEPTH, 3) for f in todo],
                                       deadline_s=120)
            for f in todo:
                evs = aout.get((f, 3))
                if evs:
                    after_eval[f] = (evs[0].cp, evs[0].mate_in)
        print(f"      after search done in {time.time() - t1:.0f}s")
    finally:
        pool.close()
    print(f"      failures: {n_failed} engine-empty, {n_illegal} illegal")

    # time calibration with the extension's local command (`go depth 18`)
    calib_times: list[float] = []
    calib_depths: list[int] = []
    engine_ms: list[float]
    if args.time_calib:
        rng_c = random.Random(args.seed)
        sample_fens = rng_c.sample(uniq_fens, min(args.time_calib,
                                                 len(uniq_fens)))
        print(f"[4/6] time calibration: {len(sample_fens)} positions with "
              f"local `go depth {TOOL_DEPTH}` (Hash 16) ...", flush=True)
        res = calibrate_time(sample_fens, args.workers)
        calib_times = [t for t, _ in res]
        calib_depths = [d for _, d in res]
        print(f"      engine think time: median {statistics.median(calib_times):.2f}s "
              f"min {min(calib_times):.2f}s max {max(calib_times):.2f}s "
              f"(depth {min(calib_depths)}..{max(calib_depths)})")
        engine_ms = [t * 1000 for t in calib_times]
    else:
        engine_ms = [2_000.0]

    # ------------------------------------------------ build the cheater moves
    rng = random.Random(args.seed + 1)
    tool_by_slot: dict[tuple[int, str], dict[int, dict]] = {}
    per_move_stats = collections.Counter()
    acc_pool = []
    for key, s in slots.items():
        ucis = tool_uci_by_slot[key]
        synth_clocks(s["moves"], engine_ms, rng,
                     args.delay_min * 1000, args.delay_max * 1000)
        tool: dict[int, dict] = {}
        for i, m in enumerate(s["moves"]):
            if not is_candidate(m):
                continue
            uci = ucis[i]
            if uci is None:
                continue
            best_uci = (m["pv1"].split()[:1] or [None])[0]
            per_move_stats["candidates"] += 1
            if uci == best_uci:
                per_move_stats["hit_top1"] += 1
            if uci in {pv.split()[:1][0] for pv in (m["pv1"], m["pv2"], m["pv3"])
                       if pv}:
                per_move_stats["in_top3"] += 1
            if uci == m["uci"]:
                tool[i] = {"uci": uci, "wc_after": m["wc_after"],
                           "wc_loss": m["wc_loss"],
                           "is_only_move": m["is_only_move"]}
                acc_pool.append(m["wc_loss"])
                continue
            b = chess.Board(m["fen"])
            b.push(chess.Move.from_uci(uci))
            af = " ".join(b.fen().split()[:4])
            cp, mate = after_eval.get(af, (None, None))
            if cp is None and mate is None:
                continue
            after_cp = None if cp is None else -cp
            after_mate = None if mate is None else -mate
            wc_after = policy.wc(after_cp, after_mate)
            wc_loss = max(0.0, m["wc_before"] - wc_after)
            is_only = False
            if uci == best_uci:
                alts = [policy.wc(m[f"cp{mp}"], m[f"mate{mp}"])
                        for mp in (2, 3)
                        if m.get(f"pv{mp}")
                        and (m.get(f"cp{mp}") is not None
                             or m.get(f"mate{mp}") is not None)]
                if alts:
                    is_only = (m["wc_before"] - max(alts)) > policy.ONLY_MOVE_MARGIN
            tool[i] = {"uci": uci, "wc_after": wc_after, "wc_loss": wc_loss,
                       "is_only_move": is_only}
            acc_pool.append(wc_loss)
        tool_by_slot[key] = tool

    # ------------------------------------------------------- verdicts
    print("[5/6] scoring simulated slots ...", flush=True)
    per_level: dict[str, dict[float, collections.Counter]] = {
        "strict": {f: collections.Counter() for f in FRACTIONS},
        "loose": {f: collections.Counter() for f in FRACTIONS},
    }
    signal_counts: dict[str, dict[str, collections.Counter]] = {
        "strict": collections.defaultdict(collections.Counter),
        "loose": collections.defaultdict(collections.Counter),
    }
    slot_stats_rows: list[dict] = []
    band_ok_n = 0
    for key, s in slots.items():
        for frac in FRACTIONS:
            moves = variant_moves(
                s["moves"], tool_by_slot[key], frac,
                random.Random(f"{args.seed}:{key[0]}:{key[1]}:{int(frac * 100)}"))
            for prof in ("strict", "loose"):
                lvl, pts, sigs, st = score_slot(
                    moves, s["rating"], stats, ref, prof)
                per_level[prof][frac][lvl] += 1
                if frac == 1.0:
                    for sg in sigs:
                        if sg["verdict"] in ("mild", "strong"):
                            signal_counts[prof][sg["key"]][sg["verdict"]] += 1
                    if prof == "strict":
                        band, bdesc = fairplay._band_ref(stats, s["rating"], ref)
                        if bdesc is not None:
                            band_ok_n += 1
                        slot_stats_rows.append({
                            "rating": s["rating"], "acc": st["midgame_acc"],
                            "perfect_rate": st["perfect_rate"],
                            "clock_cv": st["clock_cv"], "burst": st["burst"],
                            "timing_rho": st["timing_rho"],
                            "top3_share": st["top3_share"],
                            "qual_moves": st["qual_moves"],
                            "points": pts, "level": lvl,
                        })
    honest = {prof: honest_levels(stats, ref, prof)
              for prof in ("strict", "loose")}
    honest_chosen = {prof: honest_levels(
        {k: stats[k] for k, _ in chosen}, ref, prof)
        for prof in ("strict", "loose")}

    # ------------------------------------------------------- report
    print("[6/6] report")
    print("=" * 78)
    print("CHEAT-SIM BENCH — Chess Vision (SF18 depth 18, auto-move) vs fair-play")
    print("=" * 78)
    n_c = per_move_stats["candidates"] or 1
    print(f"slots simulated : {len(slots)}  (user's own games, ratings "
          f"{min(s['rating'] for s in slots.values())}.."
          f"{max(s['rating'] for s in slots.values())})  "
          f"band_ok: {band_ok_n}/{len(slots)}")
    print(f"candidates      : {per_move_stats['candidates']} contested midgame moves")
    print(f"tool move = real engine top-1 : {per_move_stats['hit_top1']}/{n_c} "
          f"({100 * per_move_stats['hit_top1'] / n_c:.1f}%)")
    print(f"tool move in real top-3       : {per_move_stats['in_top3']}/{n_c} "
          f"({100 * per_move_stats['in_top3'] / n_c:.1f}%)")
    if acc_pool:
        print(f"tool wc_loss: mean {statistics.mean(acc_pool):.3f}  "
              f"p50 {fmt(pct(acc_pool, 0.5), 3)}  p95 {fmt(pct(acc_pool, 0.95), 3)}  "
              f"share<=0.02 {100 * sum(1 for x in acc_pool if x <= 0.02) / len(acc_pool):.1f}%")
    if calib_times:
        print(f"clock model: engine think time median "
              f"{statistics.median(calib_times):.2f}s "
              f"(min {min(calib_times):.2f}, max {max(calib_times):.2f}) "
              f"+ delay {args.delay_min:.1f}-{args.delay_max:.1f}s "
              f"(extension default 0-0) + network/play 0.2-1.2s")
    else:
        print("clock model: constant 2s + network/play 0.2-1.2s")
    if slot_stats_rows:
        for k in ("acc", "perfect_rate", "clock_cv", "timing_rho", "top3_share", "burst", "points"):
            xs = [r[k] for r in slot_stats_rows if r[k] is not None]
            print(f"  {k:13s} n={len(xs):3d} p5 {fmt(pct(xs, 0.05))}  "
                  f"p50 {fmt(pct(xs, 0.5))}  p95 {fmt(pct(xs, 0.95))}")
    print()
    for prof in ("strict", "loose"):
        print(f"-- profile {prof} --")
        h = honest[prof]
        tot = sum(h.values()) or 1
        hc = honest_chosen[prof]
        print(f"  honest pool    ({tot:4d}): " + "  ".join(
            f"{lv}={h.get(lv, 0)}" for lv in ("clear", "watch", "suspicious", "highly_suspicious")))
        print(f"  honest sample  ({len(chosen):4d}): " + "  ".join(
            f"{lv}={hc.get(lv, 0)}" for lv in ("clear", "watch", "suspicious", "highly_suspicious")))
        for frac in FRACTIONS:
            c = per_level[prof][frac]
            totc = sum(c.values()) or 1
            flag = sum(c.get(lv, 0) for lv in FLAG_LEVELS)
            susp = sum(c.get(lv, 0) for lv in SUSP_LEVELS)
            print(f"  cheat {int(frac * 100):3d}%: " + "  ".join(
                f"{lv}={c.get(lv, 0)}" for lv in ("clear", "watch", "suspicious", "highly_suspicious"))
                + f"   flagged={flag}/{totc} ({100 * flag / totc:.0f}%)  susp+={susp}/{totc} ({100 * susp / totc:.0f}%)")
        fired = ", ".join(
            f"{k}:{v.get('mild', 0)}+/{v.get('strong', 0)}++"
            for k, v in sorted(signal_counts[prof].items()))
        print(f"  signals fired on cheat slots: {fired or 'none'}")
    print("=" * 78)

    if args.json:
        Path(args.json).write_text(json.dumps({
            "slots": len(slots),
            "candidates": per_move_stats["candidates"],
            "hit_top1": per_move_stats["hit_top1"],
            "slot_stats": slot_stats_rows,
            "per_level": {p: {str(f): dict(c) for f, c in v.items()}
                          for p, v in per_level.items()},
            "honest": {p: dict(c) for p, c in honest.items()},
            "honest_sample": {p: dict(c) for p, c in honest_chosen.items()},
            "signals": {p: {k: dict(v) for k, v in d.items()}
                        for p, d in signal_counts.items()},
        }, indent=1))
        print(f"raw results -> {args.json}")


if __name__ == "__main__":
    main()
