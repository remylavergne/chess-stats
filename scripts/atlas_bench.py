"""Cheat-simulator bench for the ATLAS extension (2026-12-23).

Tool studied: Chrome Web Store id `lkpgbodgmenojoncfccckiicmonijchf`
("Chess Bot & Chess Helper · Best Move Assistant with Stockfish | ATLAS",
v0.9.18, from chesscheats.com). CRX downloaded and unpacked read-only in
/tmp/ch-ext/src (never installed). Policy straight from the sources:

  * content script on chess.com reads the board and sends the FEN to the
    cloud engine POST https://engine.chesscheats.com/v1/analyze (multipv 10)
    with time_control + the player's own rating; the response carries
    `ranked` (Stockfish top 10), `maia_uci` (Maia-3 "move at your rating"),
    `book_uci`, mate/tactic flags, premove and `accuracy`;
  * it does NOT auto-move: it draws arrows and the human clicks. Its own
    instructions say: "Blue dotted: play this one. The move a player at
    your rating would make. Use it for most of your moves." / "Green:
    Stockfish's best move. Perfect engine play is easy to spot, so click
    it only a few times a game." / "Amber 2 to 4: other good moves."
    plus safe premoves and a hint-only mode;
  * anti-detection: `fpScan`/`fpMerge` fingerprint checks of chess.com's
    extension scans (DOM/storage/computedStyle/fontFace/globalVariable/uri)
    served from the licence; it hides its DOM from the selectors and
    switches itself off (`halt`) the moment a check matches.

So the bench replays the ATLAS usage on the user's OWN games (60 most
recent judgeable self rapid/blitz slots):
  green   = Stockfish best move (depth 18) on every contested move
  blue    = Maia-3 5M top-1 at the player's rating on every contested move
  mix10   = 10 % of the slot's contested moves green, the rest blue
  mix25   = 25 % green, the rest blue
Timing stays the player's REAL clock from the game (the tool only changes
which move is clicked, the human still clicks at their own pace).
Scoring: the real fair-play pipeline (fairplay._slot_stats/_score/_level,
strict + loose), vs the honest baseline of the same 60 slots.

Read-only: the DB is opened with `mode=ro`.
Run from the repo root:
  PYTHONPATH=src .venv/bin/python scripts/atlas_bench.py --slots 60 \
      --maia-python /tmp/maia-atlas/.venv/bin/python
"""
from __future__ import annotations

import argparse
import collections
import json
import random
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import chess

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "src"))
sys.path.insert(0, str(HERE))

from chessstats import fairplay  # noqa: E402
from chessstats.engine.stockfish import StockfishPool  # noqa: E402
from chessstats.labeling import ChessComLikeV2  # noqa: E402
import cheat_vision_bench as cvb  # noqa: E402

POLICY = cvb.POLICY          # chesscom_like_v2
GREEN_DEPTH = 18             # Stockfish best-move proxy (server depth unknown)
AFTER_DEPTH = cvb.AFTER_DEPTH  # 16, label-pipeline depth
FLAG_LEVELS = cvb.FLAG_LEVELS
SUSP_LEVELS = cvb.SUSP_LEVELS
# policy name -> fraction of contested moves that take the green move
MIX = {"mix10": 0.10, "mix25": 0.25}
POLICIES = ("green", "blue", "mix10", "mix25")


def oppo_rating(conn, gid: str, color: str):
    other = "black" if color == "white" else "white"
    r = conn.execute(
        "SELECT rating FROM game_player WHERE game_id=? AND color=?",
        (gid, other)).fetchone()
    return r["rating"] if r and r["rating"] else None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default="var/chessstats.db")
    ap.add_argument("--slots", type=int, default=60,
                    help="most recent judgeable self slots to simulate")
    ap.add_argument("--workers", type=int, default=12)
    ap.add_argument("--seed", type=int, default=20261223)
    ap.add_argument("--maia-python", default=None,
                    help="python with maia3 + torch installed (runs "
                         "atlas_maia_predict.py)")
    ap.add_argument("--maia-json", default=None,
                    help="precomputed atlas_maia_predict.py output")
    ap.add_argument("--json", default=None, help="write raw results here")
    args = ap.parse_args()

    conn = cvb.ro_connect(args.db)
    policy = ChessComLikeV2()
    pol_id = conn.execute("SELECT id FROM label_policy WHERE name=?",
                          (POLICY,)).fetchone()["id"]
    print(f"[1/7] reference class ({POLICY}) ...", flush=True)
    stats, ref = fairplay._compute_ref_stats(conn, POLICY)
    all_self = cvb.self_slots(conn, stats)
    chosen = all_self[:args.slots]
    print(f"      {len(all_self)} judgeable self slots; taking the "
          f"{len(chosen)} most recent (ratings "
          f"{min(r for _, r in chosen)}..{max(r for _, r in chosen)})")

    print(f"[2/7] fetching {len(chosen)} slots' moves ...", flush=True)
    slots: dict[tuple[int, str], dict] = {}
    for key, rating in chosen:
        gid, color = key
        slots[key] = {
            "rating": rating,
            "oppo_rating": oppo_rating(conn, gid, color),
            "moves": cvb.fetch_slot(conn, pol_id, gid, color),
        }
    # fair-play's maia_agreement input (Maia-3 top-1 at the slot's rating pair)
    fairplay._attach_maia(conn, {k: s["moves"] for k, s in slots.items()})

    # every candidate position (full FEN — ATLAS sends the board FEN)
    uniq_fens = sorted({m["fen"] for s in slots.values()
                        for m in s["moves"] if cvb.is_candidate(m)})
    n_cand = sum(1 for s in slots.values()
                 for m in s["moves"] if cvb.is_candidate(m))
    print(f"[3/7] {n_cand} candidate moves, {len(uniq_fens)} unique FENs",
          flush=True)

    # --- green: Stockfish depth 18 top-1
    pool = StockfishPool(args.workers, hash_mb=128)
    t0 = time.time()
    try:
        green_eval = pool.evaluate_batch(
            [(fen, GREEN_DEPTH, 1) for fen in uniq_fens], deadline_s=120)
        print(f"      green (SF d{GREEN_DEPTH}) done in {time.time() - t0:.0f}s")

        # --- blue: Maia-3 5M top-1 at the player's rating
        maia_path = Path(args.maia_json) if args.maia_json else None
        if maia_path is None:
            if not args.maia_python:
                raise SystemExit("need --maia-python or --maia-json")
            positions = []
            for key, s in slots.items():
                for m in s["moves"]:
                    if not cvb.is_candidate(m):
                        continue
                    positions.append({
                        "fen": m["fen"], "elo": s["rating"],
                        "oppo_elo": s["oppo_rating"] or s["rating"],
                    })
            tmp = Path(tempfile.mkdtemp(prefix="atlas-maia-"))
            in_p = tmp / "in.json"
            out_p = tmp / "out.json"
            in_p.write_text(json.dumps(positions))
            print(f"[4/7] Maia-3 5M predictions ({len(positions)} positions) ...",
                  flush=True)
            t1 = time.time()
            subprocess.run(
                [args.maia_python, str(HERE / "atlas_maia_predict.py"),
                 str(in_p), str(out_p)], check=True)
            print(f"      maia done in {time.time() - t1:.0f}s")
            maia_path = out_p
        else:
            print(f"[4/7] Maia predictions from {maia_path}")
        maia = json.loads(maia_path.read_text())

        def blue_uci(s, m):
            elo = s["rating"]
            oppo = s["oppo_rating"] or elo
            rec = maia.get(f"{m['fen']}|{elo}|{oppo}")
            if not rec:
                return None
            return rec.get("uci")

        # --- collect tool moves + after-positions
        def legal_after(fen, uci):
            if not uci:
                return None
            try:
                b = chess.Board(fen)
                mv = chess.Move.from_uci(uci)
                if mv not in b.legal_moves:
                    return None
                b.push(mv)
                return " ".join(b.fen().split()[:4])
            except ValueError:
                return None

        green_uci_by_slot: dict[tuple[int, str], list[str | None]] = {}
        blue_uci_by_slot: dict[tuple[int, str], list[str | None]] = {}
        after_fens: set[str] = set()
        move_stats = {"green": collections.Counter(),
                      "blue": collections.Counter()}
        n_fail_g = n_fail_b = 0
        for key, s in slots.items():
            gu, bu = [], []
            for m in s["moves"]:
                if not cvb.is_candidate(m):
                    gu.append(None)
                    bu.append(None)
                    continue
                ev = green_eval.get((m["fen"], 1))
                g = ev[0].pv_uci[0] if ev and ev[0].pv_uci else None
                afg = legal_after(m["fen"], g)
                if afg is None:
                    n_fail_g += 1
                    g = None
                buci = blue_uci(s, m)
                afb = legal_after(m["fen"], buci)
                if afb is None:
                    n_fail_b += 1
                    buci = None
                gu.append(g)
                bu.append(buci)
                best_db = (m["pv1"].split()[:1] or [None])[0]
                for name, uci, af in (("green", g, afg), ("blue", buci, afb)):
                    if uci is None:
                        continue
                    move_stats[name]["candidates"] += 1
                    if uci == best_db:
                        move_stats[name]["hit_top1"] += 1
                    if uci == m["uci"]:
                        move_stats[name]["same_as_real"] += 1
                    if af is not None and uci != m["uci"]:
                        after_fens.add(af)
            green_uci_by_slot[key] = gu
            blue_uci_by_slot[key] = bu
        print(f"      failures: green {n_fail_g}, blue {n_fail_b}; "
              f"after-positions needed: {len(after_fens)}")

        # --- after-position evals (reuse DB cache, else SF depth 16 multipv 3)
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
        print(f"[5/7] after-positions: {len(after_fens)} needed, "
              f"{len(after_fens) - len(todo)} cached in DB, {len(todo)} to "
              f"search (depth {AFTER_DEPTH}, multipv 3) ...", flush=True)
        t2 = time.time()
        if todo:
            aout = pool.evaluate_batch([(f, AFTER_DEPTH, 3) for f in todo],
                                       deadline_s=120)
            for f in todo:
                evs = aout.get((f, 3))
                if evs:
                    after_eval[f] = (evs[0].cp, evs[0].mate_in)
        print(f"      after search done in {time.time() - t2:.0f}s")
    finally:
        pool.close()

    def tool_entry(m, uci):
        """Synthesize the dict variant_moves() needs for one tool move."""
        if uci is None:
            return None
        if uci == m["uci"]:
            return {"uci": uci, "wc_after": m["wc_after"],
                    "wc_loss": m["wc_loss"],
                    "is_only_move": m["is_only_move"]}
        af = legal_after(m["fen"], uci)
        if af is None:
            return None
        cp, mate = after_eval.get(af, (None, None))
        if cp is None and mate is None:
            return None
        wc_after = policy.wc(None if cp is None else -cp,
                             None if mate is None else -mate)
        wc_loss = max(0.0, m["wc_before"] - wc_after)
        best_db = (m["pv1"].split()[:1] or [None])[0]
        is_only = False
        if uci == best_db:
            alts = [policy.wc(m[f"cp{mp}"], m[f"mate{mp}"])
                    for mp in (2, 3)
                    if m.get(f"pv{mp}")
                    and (m.get(f"cp{mp}") is not None
                         or m.get(f"mate{mp}") is not None)]
            if alts:
                is_only = (m["wc_before"] - max(alts)) > policy.ONLY_MOVE_MARGIN
        return {"uci": uci, "wc_after": wc_after, "wc_loss": wc_loss,
                "is_only_move": is_only}

    # --- build per-policy tool maps + score
    rng = random.Random(args.seed)
    per_level: dict[str, dict[str, collections.Counter]] = {
        prof: {pol: collections.Counter() for pol in POLICIES}
        for prof in ("strict", "loose")}
    signal_counts = {
        prof: {pol: collections.defaultdict(collections.Counter)
               for pol in POLICIES}
        for prof in ("strict", "loose")}
    policy_stats: dict[str, list[dict]] = {p: [] for p in POLICIES}

    print("[6/7] scoring simulated slots ...", flush=True)
    for key, s in slots.items():
        gucis = green_uci_by_slot[key]
        bucis = blue_uci_by_slot[key]
        cand_idx = [i for i, m in enumerate(s["moves"])
                    if cvb.is_candidate(m)]
        mix_green = {}
        for name, frac in MIX.items():
            k = max(1, round(frac * len(cand_idx))) if cand_idx else 0
            mix_green[name] = set(rng.sample(cand_idx, min(k, len(cand_idx))))

        tool_maps: dict[str, dict[int, dict]] = {}
        for pol in POLICIES:
            tool: dict[int, dict] = {}
            for i in cand_idx:
                m = s["moves"][i]
                if pol == "green":
                    u = gucis[i]
                elif pol == "blue":
                    u = bucis[i]
                else:  # mix: green on a fraction, blue otherwise
                    u = gucis[i] if i in mix_green[pol] else bucis[i]
                e = tool_entry(m, u)
                if e is not None:
                    tool[i] = e
            tool_maps[pol] = tool

        for pol in POLICIES:
            moves = cvb.variant_moves(s["moves"], tool_maps[pol], 1.0,
                                      random.Random(f"{args.seed}:{key}:{pol}"))
            for prof in ("strict", "loose"):
                lvl, pts, sigs, st = cvb.score_slot(
                    moves, s["rating"], stats, ref, prof)
                per_level[prof][pol][lvl] += 1
                if prof == "strict":
                    for sg in sigs:
                        if sg["verdict"] in ("mild", "strong"):
                            signal_counts[prof][pol][sg["key"]][sg["verdict"]] += 1
                    policy_stats[pol].append({
                        "rating": s["rating"], "acc": st["midgame_acc"],
                        "perfect_rate": st["perfect_rate"],
                        "clock_cv": st["clock_cv"], "burst": st["burst"],
                        "timing_rho": st["timing_rho"],
                        "points": pts, "level": lvl,
                    })

    honest = {prof: cvb.honest_levels(stats, ref, prof)
              for prof in ("strict", "loose")}
    honest_chosen = {prof: cvb.honest_levels(
        {k: stats[k] for k, _ in chosen}, ref, prof)
        for prof in ("strict", "loose")}

    # --- report
    print("[7/7] report")
    print("=" * 78)
    print("CHEAT-SIM BENCH — ATLAS (green best / blue Maia@rating) vs fair-play")
    print("=" * 78)
    print(f"slots simulated : {len(slots)}  (user's own games, ratings "
          f"{min(s['rating'] for s in slots.values())}.."
          f"{max(s['rating'] for s in slots.values())})")
    print(f"candidates      : {n_cand} contested midgame moves")
    for name in ("green", "blue"):
        ms = move_stats[name]
        c = ms["candidates"] or 1
        print(f"{name:5s}: top1-of-real {ms['hit_top1']}/{c} "
              f"({100 * ms['hit_top1'] / c:.1f}%)  same-as-real-move "
              f"{ms['same_as_real']}/{c} ({100 * ms['same_as_real'] / c:.1f}%)")
    print("timing: player's REAL clock from the game (no auto-move — the "
          "human still clicks)")
    print()
    for prof in ("strict", "loose"):
        print(f"-- profile {prof} --")
        h = honest[prof]
        tot = sum(h.values()) or 1
        hc = honest_chosen[prof]
        print(f"  honest pool   ({tot:4d}): " + "  ".join(
            f"{lv}={h.get(lv, 0)}" for lv in ("clear", "watch", "suspicious", "highly_suspicious")))
        print(f"  honest sample ({len(chosen):4d}): " + "  ".join(
            f"{lv}={hc.get(lv, 0)}" for lv in ("clear", "watch", "suspicious", "highly_suspicious")))
        for pol in POLICIES:
            c = per_level[prof][pol]
            totc = sum(c.values()) or 1
            flag = sum(c.get(lv, 0) for lv in FLAG_LEVELS)
            susp = sum(c.get(lv, 0) for lv in SUSP_LEVELS)
            print(f"  {pol:7s}: " + "  ".join(
                f"{lv}={c.get(lv, 0)}" for lv in ("clear", "watch", "suspicious", "highly_suspicious"))
                + f"   flagged={flag}/{totc} ({100 * flag / totc:.0f}%)  susp+={susp}/{totc} ({100 * susp / totc:.0f}%)")
        for pol in POLICIES:
            fired = ", ".join(
                f"{k}:{v.get('mild', 0)}+/{v.get('strong', 0)}++"
                for k, v in sorted(signal_counts[prof][pol].items()))
            print(f"  signals [{pol}]: {fired or 'none'}")
        print()
    for pol in POLICIES:
        rows = policy_stats[pol]
        def med(k):
            xs = [r[k] for r in rows if r[k] is not None]
            return statistics.median(xs) if xs else None
        print(f"  {pol:7s} median: acc {cvb.fmt(med('acc'), 1)}  "
              f"perfect {cvb.fmt(med('perfect_rate'), 2)}  "
              f"cv {cvb.fmt(med('clock_cv'), 2)}  "
              f"burst {cvb.fmt(med('burst'), 0)}")
    print("=" * 78)

    if args.json:
        Path(args.json).write_text(json.dumps({
            "slots": len(slots), "candidates": n_cand,
            "move_stats": {k: dict(v) for k, v in move_stats.items()},
            "per_level": {p: {pol: dict(c) for pol, c in v.items()}
                          for p, v in per_level.items()},
            "honest_pool": {p: dict(c) for p, c in honest.items()},
            "honest_sample": {p: dict(c) for p, c in honest_chosen.items()},
            "signals": {p: {pol: {k: dict(v) for k, v in d.items()}
                            for pol, d in v.items()}
                        for p, v in signal_counts.items()},
        }, indent=1))
        print(f"raw results -> {args.json}")


if __name__ == "__main__":
    main()
