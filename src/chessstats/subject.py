"""Fair-play subject check: fetch a third-party player's recent games from
their public site profile, ingest them under the session (subject mode: no
player row is ever marked self), engine-analyze them, and score the subject
across the whole recent sample — the per-game verdict the fair-play dot
already computes, aggregated the way the public cheat detectors do.

Aggregation mirrors the methodology of chess-cheat-detection.com (elevation
over the rating band, standout games vs the honest tail, consistency as a
one-way signal, and a refusal to conclude below a minimum decision count)
while REUSING this repo's existing fair-play scoring:

- per game, the subject's slot is scored with fairplay._score against its
  rating band (±BAND_ELO of the subject's rating; a thin/unknown band skips
  the band-quality signals, exactly like the per-game dot);
- the sample verdict is the fraction of the subject's games reaching watch+
  (the same severity ladder as repeat_offenders), compared against the
  library's own base rate (what chance would produce), with an honest
  "expected by chance" count;
- standout games: games whose quality lands beyond the reference band's
  p95 tail, reported separately (a burst must not be diluted by the mean);
- consistency: the spread of the subject's per-game quality — humans vary,
  assistance is steady. Reported as a signal, never scored as suspicion;
- MIN_DECISIONS guard: below 120 counted (contested, non-forced, out of
  book) moves the report says "not enough data" instead of concluding,
  following Regan's practice as the public detectors do.

Counted decisions ("decisions") additionally require the move to be OUT of
the opening book (the game's opening.deviation_ply marks the book exit) —
the public detectors' book filter on top of fairplay's contested window.

Honest limits (mirrored in the payload): statistical anomaly, never proof;
the reference pool is the analyzed library plus the Lichess reference
sample (500 real-time games per 200-Elo band from 400 up), so a subject
outside the sampled range still gets clock/burst signals only; preparation
and sandbagging look identical.
"""
from __future__ import annotations

import sqlite3
import statistics

from . import fairplay
from .fairplay import (BAND_ELO, DECISIVE_DIFF, MIN_BAND_SLOTS, _attach_maia,
                       _band_ref, _level, _score, _slot_stats)

# minimum counted decisions for a sample verdict at all (Regan practice, as
# the public detectors apply it): below this, chance produces spectacular
# numbers routinely and the report refuses to conclude.
MIN_DECISIONS = 120
# standout-game quality tail of the reference band (top 5% of honest games)
STANDOUT_P = 95
# the sample verdict's ladder over the expected flag rate
ELEVATED_RATE = 0.25      # flagged rate at/above this -> elevated
STRONG_RATE = 0.5         # flagged rate at/above this -> strong
CAVEATS = fairplay.CAVEATS + [
    "subject check samples the subject's PUBLIC profile only — casual and "
    "unlisted games are invisible; the sample is whatever the site exposes",
    "the reference pool is your analyzed library plus the Lichess reference "
    "sample (500 real-time games per 200-Elo band from 400 up): a subject "
    "whose rating band is still thin is judged on clock/burst signals only, "
    "never band quality",
]


def _resolve_player(conn: sqlite3.Connection, source: str,
                    username: str) -> sqlite3.Row | None:
    """The player row for a subject handle (case-insensitive, like the
    ingestor's handle matching)."""
    return conn.execute(
        "SELECT id FROM player WHERE source=? AND lower(source_username)=?",
        (source, username.lower())).fetchone()


def _subject_games(conn: sqlite3.Connection, source: str, username: str,
                   limit: int = 20) -> list[sqlite3.Row]:
    """The subject's most recent games in the DB (both colors count — a
    subject check samples their whole recent play), newest first."""
    pid = _resolve_player(conn, source, username)
    if pid is None:
        return []
    return conn.execute(
        """SELECT gp.game_id AS gid, gp.color, g.source, g.time_class,
                  g.start_utc, g.result, gp.rating,
                  o.deviation_ply
           FROM game_player gp
           JOIN game g ON g.id=gp.game_id
           LEFT JOIN opening o ON o.game_id=gp.game_id
           WHERE gp.player_id=? AND g.rules='chess'
           ORDER BY g.start_utc DESC, g.id DESC LIMIT ?""",
        (pid["id"], limit)).fetchall()


def _labeled_slots(conn: sqlite3.Connection, policy: str,
                   gids: list[int]) -> dict[tuple[int, str], list[dict]]:
    """fairplay._slots restricted to the subject's games: the same
    labeled-move query and engine-line enrichment, scoped by game id."""
    pol = conn.execute("SELECT id FROM label_policy WHERE name=?",
                       (policy,)).fetchone()
    if not pol:
        raise KeyError(f"policy {policy!r} not found")
    if not gids:
        return {}
    q = ",".join("?" * len(gids))
    ev: dict[tuple[int, int, int], tuple] = {}
    for r in conn.execute(
            """SELECT position_id, eval_run_id, multipv, cp, mate_in, pv
               FROM evaluation
               WHERE eval_run_id IN (SELECT DISTINCT eval_run_id
                                     FROM move_label WHERE policy_id=?)""",
            (pol["id"],)):
        ev[(r["position_id"], r["eval_run_id"], r["multipv"])] = (
            r["cp"], r["mate_in"], r["pv"])
    out: dict[tuple[int, str], list[dict]] = {}
    for r in conn.execute(
            f"""SELECT m.game_id AS gid,
                      (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
                          AS color,
                      pp.piece_count, m.clock_ms, ml.wc_loss, ml.is_only_move,
                      ml.wc_before, ml.wc_after, g.time_class, g.time_control,
                      m.uci, m.played_position_id AS pid, ml.eval_run_id AS run,
                      m.ply
               FROM move m
               JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
               JOIN game g ON g.id=m.game_id AND g.rules='chess'
               JOIN position pp ON pp.id=m.played_position_id
               WHERE m.game_id IN ({q})
               ORDER BY m.game_id, m.ply""", (pol["id"], *gids)):
        d = dict(r)
        pid, run = d["pid"], d.pop("run")   # keep pid: _attach_maia keys on it
        for mp in (1, 2, 3):        # engine lines of the labeled run
            e = ev.get((pid, run, mp))
            d[f"cp{mp}"], d[f"mate{mp}"], d[f"pv{mp}"] = e if e else (None,) * 3
        out.setdefault((d["gid"], d["color"]), []).append(d)
    _attach_maia(conn, out)
    return out


def _qualifying_moves(moves: list[dict],
                      deviation_ply: int | None) -> list[dict]:
    """The subject's COUNTED decisions in one game: contested (win chance
    0.1-0.9 before the move), not forced, in play (piece_count < 28), and
    past the opening book when the book says where the game left it. The
    public detectors' 'decision' filter on top of fairplay's contested
    window."""
    out = []
    for m in moves:
        if m["wc_before"] is None or m["wc_loss"] is None:
            continue
        if not (DECISIVE_DIFF <= m["wc_before"] <= 1 - DECISIVE_DIFF):
            continue
        if m.get("piece_count", 0) >= 28 or m.get("is_only_move"):
            continue
        # deviation_ply is the 1-based ply whose resulting position first
        # leaves the book; move.ply is 0-based, so the first OUT-of-book move
        # is ply == deviation_ply - 1 (keep it; only earlier moves are book).
        if deviation_ply is not None and m["ply"] < deviation_ply - 1:
            continue    # still in the opening book line
        out.append(m)
    return out


def _latest_rating(games: list) -> int | None:
    """The subject's most recent known rating (games are newest-first)."""
    for g in games:
        if g["rating"] is not None:
            return g["rating"]
    return None


def _band_for(conn: sqlite3.Connection, policy: str, rating: int | None,
              ref: dict) -> tuple[dict, dict | None]:
    """The rating band the subject is judged against: the library's slots
    within ±BAND_ELO of the subject's rating (fairplay._band_ref). Thin or
    unknown band -> (global reference, None): the caller then skips the
    band-quality signals, exactly like the per-game dot."""
    stats, _ = fairplay._ref_stats(conn, policy)
    return _band_ref(stats, rating, ref)


def _base_rate(conn: sqlite3.Connection, policy: str, band: dict,
               band_ok: bool) -> tuple[float, int]:
    """The library's own flag frequency under the strict profile: the share
    of judged opponent slots reaching watch+. That is what chance would
    produce for an honest player — the 'expected by chance' yardstick."""
    stats, _ = fairplay._ref_stats(conn, policy)
    prof = fairplay._PROFILES["strict"]
    judged = flagged = 0
    for s in stats.values():
        if s is None or s.get("is_bot"):
            continue
        if s["midgame_acc"] is None and s["clock_cv"] is None:
            continue
        pts, _ = _score(s, band, prof, band_ok=band_ok)
        judged += 1
        if pts >= prof["levels"][2]:
            flagged += 1
    return ((flagged / judged) if judged else 0.0), judged


def _standout_cut(band: dict) -> tuple[float | None, float | None]:
    """The band's top STANDOUT_P tail for quality (accuracy / perfect rate):
    games beyond it are standouts even when the sample mean stays ordinary
    (the burst signal the public detectors keep separate)."""
    if not band.get("acc") or not band.get("perfect"):
        return None, None
    acc = sorted(band["acc"])
    perf = sorted(band["perfect"])
    return (acc[int(STANDOUT_P / 100 * (len(acc) - 1))],
            perf[int(STANDOUT_P / 100 * (len(perf) - 1))])


def _consistency(per_game: list[dict]) -> dict | None:
    """Per-game quality spread for the subject: stdev of the per-game
    midgame accuracy. One-way signal (reported, never subtracted): humans
    vary, assistance is steady. None when fewer than 3 games have quality."""
    accs = [e["midgame_acc"] for e in per_game
            if e.get("midgame_acc") is not None]
    if len(accs) < 3:
        return None
    return {"stddev_acc": round(statistics.pstdev(accs), 1),
            "games": len(accs), "min_acc": round(min(accs), 1),
            "max_acc": round(max(accs), 1)}


def report(conn: sqlite3.Connection, source: str, username: str, *,
           limit: int = 20,
           policy: str = "chesscom_like_v2") -> dict:
    """The subject-check report for one player's recent games. Pure read:
    the games must already be ingested + analyzed (the job does that); this
    function only scores what is in the DB."""
    games = _subject_games(conn, source, username, limit)
    if not games:
        raise LookupError(
            f"no games found for {source}:{username} — run the check first")
    rating = _latest_rating(games)
    stats_ref, ref = fairplay._ref_stats(conn, policy)
    band, bdesc = _band_for(conn, policy, rating, ref)
    band_ok = bdesc is not None
    base, judged = _base_rate(conn, policy, band, band_ok)
    slots = _labeled_slots(conn, policy, [g["gid"] for g in games])

    analyzed = 0
    per_game: list[dict] = []
    pooled_moves: list[dict] = []
    for g in games:
        gid, color = g["gid"], g["color"]
        all_moves = slots.get((gid, color), [])
        qual = _qualifying_moves(all_moves, g["deviation_ply"])
        st = _slot_stats([dict(m) for m in all_moves])
        entry = {"game_id": gid, "color": color, "time_class": g["time_class"],
                 "start_utc": g["start_utc"], "rating": g["rating"],
                 "qual_moves": len(qual), "analyzed": st is not None,
                 "level": None, "points": None, "signals": [],
                 "midgame_acc": None, "perfect_rate": None}
        if st is not None:
            analyzed += 1
            pooled_moves.extend(qual)
            pts, signals = _score(st, band, fairplay._PROFILES["strict"],
                                  band_ok=band_ok)
            entry["level"] = _level(pts, fairplay._PROFILES["strict"], signals)
            entry["points"] = pts
            entry["signals"] = [s for s in signals if s["verdict"] != "normal"]
            entry["midgame_acc"] = (round(st["midgame_acc"], 1)
                                    if st["midgame_acc"] is not None else None)
            entry["perfect_rate"] = (round(st["perfect_rate"], 3)
                                     if st["perfect_rate"] is not None else None)
        per_game.append(entry)

    decisions = len(pooled_moves)
    flagged = [e for e in per_game
               if e["level"] in ("watch", "suspicious", "highly_suspicious")]
    pooled_stat = (_slot_stats([dict(m) for m in pooled_moves])
                   if decisions else None)
    enough = decisions >= MIN_DECISIONS
    expected = round(base * len(per_game), 1)
    rate = (len(flagged) / len(per_game)) if per_game else 0.0

    # sample verdict: the flag rate vs the library base rate, guarded by the
    # minimum decision count (below it, nothing is concluded)
    if not enough or not per_game:
        verdict = "insufficient_data"
    elif rate >= STRONG_RATE and len(flagged) >= 3:
        verdict = "strong"
    elif rate >= ELEVATED_RATE and len(flagged) >= 2:
        verdict = "elevated"
    elif len(flagged) >= 1:
        verdict = "watch"
    else:
        verdict = "clear"

    acc_cut, perf_cut = _standout_cut(band)
    standouts = []
    if acc_cut is not None or perf_cut is not None:
        for e in per_game:
            hit_acc = (acc_cut is not None and e["midgame_acc"] is not None
                       and e["midgame_acc"] >= acc_cut)
            hit_perf = (perf_cut is not None and e["perfect_rate"] is not None
                        and e["perfect_rate"] >= perf_cut)
            if hit_acc or hit_perf:
                standouts.append({"game_id": e["game_id"],
                                  "midgame_acc": e["midgame_acc"],
                                  "perfect_rate": e["perfect_rate"]})

    return {
        "source": source, "username": username, "policy": policy,
        "rating": rating, "requested": limit,
        "games_found": len(per_game), "games_analyzed": analyzed,
        "decisions": decisions, "min_decisions": MIN_DECISIONS,
        "enough_data": enough,
        "flagged": len(flagged), "expected_by_chance": expected,
        "flag_rate": round(rate, 3), "base_rate": round(base, 4),
        "judged_slots": judged,
        "verdict": verdict,
        "band": bdesc,
        "pooled": ({k: (round(v, 3) if isinstance(v, float) else v)
                    for k, v in pooled_stat.items()}
                   if pooled_stat else None),
        "standout_cut": {"acc": round(acc_cut, 1) if acc_cut is not None else None,
                         "perfect": round(perf_cut, 3) if perf_cut is not None else None},
        "standouts": standouts,
        "consistency": _consistency(per_game),
        "caveats": CAVEATS,
        "per_game": per_game,
    }