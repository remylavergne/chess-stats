"""Cheat-simulator bench for the fair-play scoring (Option A, 2026-12-18).

Tool studied: Eugenenoble2005/chesscheat (browser extension for chess.com,
source cloned and read 2026-12-18). Its policy, straight from its source:
  * builds the FEN from the DOM: piece placement + side to move ONLY — no
    castling rights, no en-passant square, no clocks -> the engine believes
    castling is illegal for the whole game;
  * sends `go wtime 300000 btime 300000 winc 2000 binc 2000` on every
    position (constant 5 min + 2 s/move budget; its `go depth` line is built
    with single quotes and is ignored by Stockfish);
  * shows the bestmove's squares -> the human clicks them.
So the bench replays that policy on positions from the fair-play reference
pool (the Lichess open-database sample, game.is_reference=1):

  1. tool move at each contested midgame position = Stockfish depth-16
     multipv-1 on the STRIPPED FEN (placement + side to move);
  2. that move is scored in the REAL position with the current label policy
     (chesscom_like_v2): wc_after, wc_loss, is_only_move, engine-line
     membership;
  3. per-slot stats are rebuilt with fairplay._slot_stats and scored with
     fairplay._score / _level against the existing reference class, for the
     strict and loose profiles and for cheat fractions 25/50/75/100 %;
  4. engine think time is measured on a small subsample with the tool's
     exact UCI time commands to feed the clock model (constant budget +
     human click latency).

Read-only: the DB is opened with `mode=ro`; nothing is written to it.
Run from the repo root:
  PYTHONPATH=src .venv/bin/python scripts/cheat_sim_bench.py --slots 60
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
DEPTH = 16
FRACTIONS = (0.25, 0.5, 0.75, 1.0)
FLAG_LEVELS = ("watch", "suspicious", "highly_suspicious")
SUSP_LEVELS = ("suspicious", "highly_suspicious")


def ro_connect(path: str) -> sqlite3.Connection:
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


# --------------------------------------------------------------- sampling

def reference_slots(conn, stats) -> dict[tuple[int, str], int]:
    """Reference-sample slots that already carry a perfect_rate (>= 24
    qualifying moves) and a rating — the slots a verdict can be built on."""
    rows = conn.execute(
        """SELECT g.id AS gid, gp.color, gp.rating
           FROM game g JOIN game_player gp ON gp.game_id = g.id
           WHERE g.is_reference = 1 AND g.rules = 'chess'""").fetchall()
    out: dict[tuple[int, str], int] = {}
    for r in rows:
        st = stats.get((r["gid"], r["color"]))
        if st and st.get("perfect_rate") is not None and st.get("rating") is not None:
            out[(r["gid"], r["color"])] = r["rating"]
    return out


def sample_slots(slots: dict[tuple[int, str], int], k: int, seed: int):
    """Rating-band-stratified sample: at least one slot per 200-Elo band,
    the rest proportional to the available reference slots."""
    rng = random.Random(seed)
    by_band: dict[int, list] = collections.defaultdict(list)
    for key, rating in slots.items():
        by_band[rating // 200 * 200].append(key)
    bands = sorted(by_band)
    total = sum(len(v) for v in by_band.values())
    alloc = {b: 1 for b in bands}
    remaining = max(0, k - len(bands))
    for b in bands:
        alloc[b] += round(remaining * len(by_band[b]) / total)
    picked = []
    for b in bands:
        pool = sorted(by_band[b])
        picked += rng.sample(pool, min(alloc[b], len(pool)))
    return sorted(picked, key=lambda key: (slots[key], key))


# ------------------------------------------------------------- DB reading

def fetch_slot(conn, pol_id: int, gid: int, color: str) -> list[dict]:
    """The cheater side's moves in one game, joined to their labels and to
    the labeled run's multipv-1..3 evaluations of every played position."""
    game = conn.execute("SELECT time_class FROM game WHERE id=?", (gid,)).fetchone()
    want_even = 1 if color == "white" else 0
    rows = conn.execute(
        """SELECT m.id AS mid, m.ply, m.uci, m.played_position_id AS pid,
                  pp.piece_count, pp.fen, ml.eval_run_id AS run,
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
             "time_class": game["time_class"], "wc_before": r["wc_before"],
             "wc_after": r["wc_after"], "wc_loss": r["wc_loss"],
             "is_only_move": bool(r["is_only_move"])}
        for mp in (1, 2, 3):
            cp, mate, pv = ev.get((r["run"], r["pid"], mp), (None, None, ""))
            d[f"cp{mp}"], d[f"mate{mp}"], d[f"pv{mp}"] = cp, mate, pv
        moves.append(d)
    return moves


def stripped_fen(fen: str) -> str:
    """What the extension feeds Stockfish: placement + side to move only."""
    parts = fen.split()
    return f"{parts[0]} {parts[1]}"


def is_candidate(m: dict) -> bool:
    """The qual filter of fairplay._slot_stats (contested midgame move)."""
    wb = m["wc_before"]
    return (wb is not None
            and fairplay.DECISIVE_DIFF <= wb <= 1 - fairplay.DECISIVE_DIFF
            and m["piece_count"] < 28)


# ------------------------------------------------------- engine time model

def timed_search(fen: str, wtime=300000, btime=300000,
                 winc=2000, binc=2000) -> tuple[float, int, str] | None:
    """Run the tool's exact UCI time command on one stripped FEN."""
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
        send("setoption name Threads value 1")
        send("setoption name Hash value 128")
        send("isready")
        for line in p.stdout:
            if line.strip() == "readyok":
                break
        send(f"position fen {fen}")
        t0 = time.monotonic()
        send(f"go wtime {wtime} btime {btime} winc {winc} binc {binc}")
        depth = 0
        for line in p.stdout:
            if line.startswith("info"):
                parts = line.split()
                if "depth" in parts:
                    depth = max(depth, int(parts[parts.index("depth") + 1]))
            if line.startswith("bestmove"):
                return time.monotonic() - t0, depth, line.split()[1]
        return None
    finally:
        try:
            p.kill()
        except Exception:
            pass


def calibrate_time(fens: list[str], workers: int) -> list[tuple[float, int]]:
    with ThreadPoolExecutor(max_workers=max(1, workers)) as ex:
        out = list(ex.map(lambda f: timed_search(f), fens))
    return [(t, d) for r in out if r for (t, d, _b) in [r]]


# ------------------------------------------------------------- simulation

def synth_clocks(moves: list[dict], engine_ms: list[float],
                 rng: random.Random) -> None:
    """Give each cheater move a clock reading that encodes the modelled
    per-move spend (tool's constant engine budget + human click latency).
    fairplay._slot_stats derives spent = prev_clock + inc - clock; with a
    strictly decreasing clock (inc=0) each move's spend is the one assigned
    here (its first move is skipped, as in the real derivation)."""
    clock = 3_600_000
    for m in moves:
        spend = rng.choice(engine_ms) + rng.uniform(300, 1500)
        clock -= int(spend)
        m["clock_ms"] = clock


def variant_moves(base: list[dict], tool: dict[int, dict], frac: float,
                  rng: random.Random) -> list[dict]:
    """Copies of the slot's moves where `frac` of the candidate moves use the
    tool's move (its uci/wc_after/wc_loss/is_only) and the rest keep the
    real player's move."""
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
    ap.add_argument("--slots", type=int, default=60)
    ap.add_argument("--workers", type=int, default=12)
    ap.add_argument("--seed", type=int, default=20261218)
    ap.add_argument("--time-calib", type=int, default=12,
                    help="positions searched with the tool's exact time "
                         "command to calibrate the clock model (0 = skip; "
                         "constant 28 s/move is used instead)")
    ap.add_argument("--json", default=None, help="write raw results here")
    args = ap.parse_args()

    conn = ro_connect(args.db)
    policy = ChessComLikeV2()
    pol_id = conn.execute("SELECT id FROM label_policy WHERE name=?",
                          (POLICY,)).fetchone()["id"]
    print(f"[1/6] reference class ({POLICY}) ...", flush=True)
    stats, ref = fairplay._compute_ref_stats(conn, POLICY)
    refslots = reference_slots(conn, stats)
    print(f"      pool: {ref['n_slots']} judgeable slots; "
          f"{len(refslots)} reference-sample slots with a perfect_rate")

    chosen = sample_slots(refslots, args.slots, args.seed)
    print(f"[2/6] sampled {len(chosen)} slots "
          f"(ratings {min(refslots[k] for k in chosen)}.."
          f"{max(refslots[k] for k in chosen)})")

    slots: dict[tuple[int, str], dict] = {}
    for key in chosen:
        gid, color = key
        slots[key] = {"rating": refslots[key], "moves": fetch_slot(conn, pol_id, gid, color)}

    # every candidate position, deduped by stripped FEN
    uniq_stripped = sorted({stripped_fen(m["fen"])
                            for s in slots.values() for m in s["moves"]
                            if is_candidate(m)})
    n_cand = sum(1 for s in slots.values() for m in s["moves"] if is_candidate(m))
    print(f"[3/6] engine: {n_cand} candidate moves, {len(uniq_stripped)} unique "
          f"stripped FENs at depth {DEPTH} (multipv 1) ...", flush=True)
    pool = StockfishPool(args.workers, hash_mb=128)
    t0 = time.time()
    try:
        tool_eval = pool.evaluate_batch(
            [(fen, DEPTH, 1) for fen in uniq_stripped], deadline_s=120)
        print(f"      stripped search done in {time.time() - t0:.0f}s")

        # real position after the tool move (only when the tool move differs
        # from what the reference player actually played)
        tool_uci_by_slot: dict[tuple[int, str], list[str | None]] = {}
        after_fens: set[str] = set()
        n_failed, n_illegal = 0, 0
        for key, s in slots.items():
            uc = []
            for m in s["moves"]:
                if not is_candidate(m):
                    uc.append(None)
                    continue
                evs = tool_eval.get((stripped_fen(m["fen"]), 1))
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

        # after-position evaluations: reuse the DB cache when the position is
        # already evaluated in the same run, engine-evaluate the rest
        runs = sorted({m["run"] for s in slots.values() for m in s["moves"]})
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
              f"{len(after_fens) - len(todo)} already cached in DB, "
              f"{len(todo)} to search (multipv 3)", flush=True)
        t1 = time.time()
        if todo:
            aout = pool.evaluate_batch([(f, DEPTH, 3) for f in todo],
                                       deadline_s=120)
            for f in todo:
                evs = aout.get((f, 3))
                if evs:
                    after_eval[f] = (evs[0].cp, evs[0].mate_in)
        print(f"      after search done in {time.time() - t1:.0f}s")
    finally:
        pool.close()
    print(f"      failures: {n_failed} engine-empty, {n_illegal} illegal")

    # time calibration with the tool's exact UCI time commands
    engine_ms: list[float]
    calib_times: list[float] = []
    calib_depths: list[int] = []
    if args.time_calib:
        rng_c = random.Random(args.seed)
        sample_fens = rng_c.sample(uniq_stripped, min(args.time_calib, len(uniq_stripped)))
        print(f"[4/6] time calibration: {len(sample_fens)} positions with "
              f"`go wtime 300000 btime 300000 winc 2000 binc 2000` ...", flush=True)
        res = calibrate_time(sample_fens, args.workers)
        calib_times = [t for t, _ in res]
        calib_depths = [d for _, d in res]
        print(f"      engine think time: median {statistics.median(calib_times):.1f}s "
              f"min {min(calib_times):.1f}s max {max(calib_times):.1f}s "
              f"(depth {min(calib_depths)}..{max(calib_depths)})")
        print("      times: " + " ".join(f"{t:.1f}" for t in sorted(calib_times)))
        engine_ms = [t * 1000 for t in calib_times]
    else:
        engine_ms = [28_000.0]

    # ------------------------------------------------ build the cheater moves
    rng = random.Random(args.seed + 1)
    tool_by_slot: dict[tuple[int, str], dict[int, dict]] = {}
    per_move_stats = collections.Counter()
    castling_info = collections.Counter()
    acc_pool = []
    for key, s in slots.items():
        ucis = tool_uci_by_slot[key]
        synth_clocks(s["moves"], engine_ms, rng)
        tool: dict[int, dict] = {}
        for i, m in enumerate(s["moves"]):
            if not is_candidate(m):
                continue
            uci = ucis[i]
            if uci is None:
                continue
            best_uci = (m["pv1"].split()[:1] or [None])[0]
            row_castle = m["fen"].split()[2] != "-"
            best_castle = bool(best_uci) and _is_castle_move(m["fen"], best_uci)
            per_move_stats["candidates"] += 1
            if row_castle:
                castling_info["castling_rights"] += 1
            if best_castle:
                castling_info["best_is_castle"] += 1
            if uci == best_uci:
                per_move_stats["hit_top1"] += 1
            if uci in {pv.split()[:1][0] for pv in (m["pv1"], m["pv2"], m["pv3"]) if pv}:
                per_move_stats["in_top3"] += 1
            if uci == m["uci"]:
                tool[i] = {"uci": uci, "wc_after": m["wc_after"],
                           "wc_loss": m["wc_loss"],
                           "is_only_move": m["is_only_move"]}
                acc_pool.append(m["wc_loss"])
                continue
            if uci != best_uci and row_castle:
                castling_info["mismatch_with_castling_rights"] += 1
            if uci != best_uci and best_castle:
                castling_info["mismatch_best_was_castle"] += 1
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
    ref_keys = set(refslots)
    honest_refslots = {k: v for k, v in stats.items() if k in ref_keys}
    honest_ref = {prof: honest_levels(honest_refslots, ref, prof)
                  for prof in ("strict", "loose")}
    honest_sampled = {prof: honest_levels(
        {k: stats[k] for k in chosen}, ref, prof)
        for prof in ("strict", "loose")}

    # ------------------------------------------------------- report
    print("[6/6] report")
    print("=" * 78)
    print("CHEAT-SIM BENCH — chesscheat policy vs fair-play scoring")
    print("=" * 78)
    n_c = per_move_stats["candidates"] or 1
    print(f"slots simulated : {len(slots)}  (reference sample, ratings "
          f"{min(s['rating'] for s in slots.values())}.."
          f"{max(s['rating'] for s in slots.values())})  band_ok: {band_ok_n}/{len(slots)}")
    print(f"candidates      : {per_move_stats['candidates']} contested midgame moves")
    print(f"tool move = real engine top-1 : {per_move_stats['hit_top1']}/{n_c} "
          f"({100 * per_move_stats['hit_top1'] / n_c:.1f}%)")
    print(f"tool move in real top-3       : {per_move_stats['in_top3']}/{n_c} "
          f"({100 * per_move_stats['in_top3'] / n_c:.1f}%)")
    print(f"castling: rights present {castling_info['castling_rights']}, "
          f"top-1 was castle {castling_info['best_is_castle']}, "
          f"mismatch w/ rights {castling_info['mismatch_with_castling_rights']}, "
          f"mismatch w/ best castle {castling_info['mismatch_best_was_castle']}")
    if acc_pool:
        print(f"tool wc_loss: mean {statistics.mean(acc_pool):.3f}  "
              f"p50 {fmt(pct(acc_pool, 0.5), 3)}  p95 {fmt(pct(acc_pool, 0.95), 3)}  "
              f"share<=0.02 {100 * sum(1 for x in acc_pool if x <= 0.02) / len(acc_pool):.1f}%")
    print(f"clock model: engine think time "
          + (f"median {statistics.median(calib_times):.1f}s (min {min(calib_times):.1f}, "
             f"max {max(calib_times):.1f}) + click 0.3-1.5s"
             if calib_times else "constant 28s + click 0.3-1.5s"))
    if slot_stats_rows:
        for k in ("acc", "perfect_rate", "clock_cv", "timing_rho", "top3_share", "burst", "points"):
            xs = [r[k] for r in slot_stats_rows if r[k] is not None]
            print(f"  {k:13s} n={len(xs):3d} p5 {fmt(pct(xs, 0.05))}  "
                  f"p50 {fmt(pct(xs, 0.5))}  p95 {fmt(pct(xs, 0.95))}")
    print()
    for prof in ("strict", "loose"):
        print(f"-- profile {prof} --")
        h = honest[prof]
        hr = honest_ref[prof]
        tot = sum(h.values()) or 1
        tot_r = sum(hr.values()) or 1
        hs = honest_sampled[prof]
        print(f"  honest pool   ({tot:4d}): " + "  ".join(
            f"{lv}={h.get(lv, 0)}" for lv in ("clear", "watch", "suspicious", "highly_suspicious")))
        print(f"  honest refslots({tot_r:4d}): " + "  ".join(
            f"{lv}={hr.get(lv, 0)}" for lv in ("clear", "watch", "suspicious", "highly_suspicious")))
        print(f"  honest sample ({len(chosen):4d}): " + "  ".join(
            f"{lv}={hs.get(lv, 0)}" for lv in ("clear", "watch", "suspicious", "highly_suspicious")))
        for frac in FRACTIONS:
            c = per_level[prof][frac]
            totc = sum(c.values()) or 1
            flag = sum(c.get(lv, 0) for lv in FLAG_LEVELS)
            susp = sum(c.get(lv, 0) for lv in SUSP_LEVELS)
            print(f"  cheat {int(frac * 100):3d}%: " + "  ".join(
                f"{lv}={c.get(lv, 0)}" for lv in ("clear", "watch", "suspicious", "highly_suspicious"))
                + f"   flagged={flag}/{totc} ({100 * flag / totc:.0f}%)  susp+={susp}/{totc} ({100 * susp / totc:.0f}%)")
        print(f"  TPR/FPR: cheat(all) flagged={100 * sum(per_level[prof][1.0].get(lv, 0) for lv in FLAG_LEVELS) / max(1, sum(per_level[prof][1.0].values())):.0f}% "
              f"vs honest pool flagged={100 * sum(h.get(lv, 0) for lv in FLAG_LEVELS) / tot:.1f}%"
              f" (susp+: {100 * sum(h.get(lv, 0) for lv in SUSP_LEVELS) / tot:.2f}%)")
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
            "castling": dict(castling_info),
            "slot_stats": slot_stats_rows,
            "per_level": {p: {str(f): dict(c) for f, c in v.items()}
                          for p, v in per_level.items()},
            "honest": {p: dict(c) for p, c in honest.items()},
            "honest_refslots": {p: dict(c) for p, c in honest_ref.items()},
            "signals": {p: {k: dict(v) for k, v in d.items()}
                        for p, d in signal_counts.items()},
        }, indent=1))
        print(f"raw results -> {args.json}")


def _is_castle_move(fen: str, uci: str) -> bool:
    try:
        b = chess.Board(fen)
        mv = chess.Move.from_uci(uci)
        return mv in b.legal_moves and b.is_castling(mv)
    except ValueError:
        return False


if __name__ == "__main__":
    main()
