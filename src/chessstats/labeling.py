"""Label policies: pure functions engine-numbers -> labels (D-4, D-5, D-7).

No I/O, no LLM. Versioned by definition_hash; re-tuning thresholds = new
policy row + SQL recompute.
"""
from __future__ import annotations

import hashlib
import json
from typing import Optional

from .core.contracts import Label, LabelPolicy, MoveEvalContext

MATE_CP = 10_000  # mate scores clamp here for wc math (policy-tunable)


def wc_from_cp(cp_signed_for_mover: Optional[int], mate: Optional[int],
               k: float = 400.0) -> float:
    """Win chance [0..1] from mover POV. Logistic on centipawns (k = curve
    steepness); mate scores map to ~0/1. k=400 is the lichess convention;
    ChessComLikeV2 fits its own k from site data (D-7 calibration)."""
    if mate is not None:
        return 0.999 if mate > 0 else 0.001
    cp = cp_signed_for_mover if cp_signed_for_mover is not None else 0
    return 1.0 / (1.0 + 10.0 ** (-cp / k))


class ChessComLikeV1(LabelPolicy):
    """Win-chance-loss thresholds approximating chess.com tiers (D-7),
    calibrated later against a handful of paywalled games. Distinct from the
    site only in that everything here is reproducible and versioned."""

    policy_name = "chesscom_like_v1"

    # wc_loss upper edges; loss below EXCELLENT and played!=best => excellent
    EXCELLENT = 0.01
    GOOD = 0.03
    DUBIOUS = 0.08
    INACCURACY = 0.15
    MISTAKE = 0.30          # beyond MISTAKE => blunder
    ONLY_MOVE_MARGIN = 0.10  # wc gap best vs next-best to call a move forced
    BRILLIANT_MIN_DEPTH = 15  # engine found the best line only this deep

    def definition(self) -> dict:
        d = {k: getattr(self, k) for k in
             ("EXCELLENT", "GOOD", "DUBIOUS", "INACCURACY", "MISTAKE",
              "ONLY_MOVE_MARGIN", "BRILLIANT_MIN_DEPTH")}
        d["mate_cp"] = MATE_CP
        return d

    def classify(self, ctx: MoveEvalContext) -> Label:
        # before: side-to-move IS the mover; after: side-to-move is the
        # opponent -> flip cp AND mate sign for the mover's POV.
        wc_before = wc_from_cp(ctx.evaluation.cp, ctx.evaluation.mate_in)
        after_cp = None if ctx.played_eval.cp is None else -ctx.played_eval.cp
        after_mate = None if ctx.played_eval.mate_in is None else -ctx.played_eval.mate_in
        wc_after = wc_from_cp(after_cp, after_mate)
        loss = max(0.0, wc_before - wc_after)
        best_uci = ctx.best_move_uci
        played_best = best_uci is not None and ctx.uci == best_uci

        reason: dict = {"wc_loss": round(loss, 4)}
        if not played_best and best_uci and ctx.evaluation.pv_uci:
            reason["engine_best_uci"] = best_uci
            reason["engine_best_san"] = ctx.best_move_san
            reason["engine_line"] = " ".join(ctx.evaluation.pv_uci[:8])

        # only-move: every alternative collapses the evaluation (multipv 2..)
        is_only = False
        if played_best and ctx.alternatives:
            alt_wc = max(
                wc_from_cp(alt.evaluation.cp, alt.evaluation.mate_in)
                for alt in ctx.alternatives
            )
            is_only = (wc_before - alt_wc) > self.ONLY_MOVE_MARGIN
        reason["is_only_move"] = int(is_only)

        if played_best:
            found = ctx.found_at_depth or ctx.evaluation.first_found_depth
            if (ctx.is_sac or is_only) and found is not None and found >= self.BRILLIANT_MIN_DEPTH:
                label = "brilliant"
                reason["brilliant_reason"] = (
                    f"first found at depth {found}; "
                    + ("sacrifice" if ctx.is_sac else "only move"))
            else:
                label = "best"
        elif loss <= self.EXCELLENT:
            label = "excellent"
        elif loss <= self.GOOD:
            label = "good"
        elif loss <= self.DUBIOUS:
            label = "dubious"
        elif loss < self.INACCURACY:
            label = "inaccuracy"
        elif loss < self.MISTAKE:
            label = "mistake"
        else:
            label = "blunder"

        return Label(
            label=label,
            cp_loss=loss,               # wc-based (policy name says chesscom-like)
            wc_before=wc_before, wc_after=wc_after, wc_loss=loss,
            is_only_move=is_only,
            is_sac=ctx.is_sac,
            found_at_depth=ctx.found_at_depth or ctx.evaluation.first_found_depth,
            reason=reason,
        )


class ChessComLikeV2(LabelPolicy):
    """chess.com Classification V2 (published Feb 2026): expected-points
    delta bands, tuned on 548 games' public per-game `accuracies` (D-7
    calibration 2026-11-30: mad 4.9 pts vs site accuracy, r=0.91).

    Differences from V1 (kept read-only for comparison):
      * bands are the site's published cutoffs (no `dubious` tier);
      * win-chance curve k=1200 (flat, non-rating-conditioned fit at our
        ELO range) instead of the lichess k=400 heuristic;
      * brilliant = offered piece-sacrifice gate (site's V2 definition,
        implemented 2026-12-09): the mover's best move hands over a piece
        the opponent's best reply captures (deficit >= 2, real: >= 4 or a
        king take) and the position still holds after. The V1 only-move+
        depth branch was closer to the site's `Great`, no slot here.

    Accuracy model (site scale is opaque): acc = 100*(1 - mean(min(ACC_CAP,
    ACC_SCALE * ep_loss))) reproduces public site accuracies within
    ±10 pts on 88% of 548 paired samples."""

    policy_name = "chesscom_like_v2"

    WINCHANCE_K = 1200.0
    # published V2 upper edges (expected points lost)
    EXCELLENT = 0.02
    GOOD = 0.05
    INACCURACY = 0.10
    MISTAKE = 0.20              # beyond MISTAKE => blunder
    ONLY_MOVE_MARGIN = 0.10     # also the brilliant-candidate collapse trigger
    BRILLIANT_MIN_DEPTH = 15   # V1 gate only; V2 brilliant no longer gates
                               # on depth (2026-12-09) — kept in definition()
                               # for policy-hash stability
    BRILLIANT_MIN_EP_AFTER = 0.40   # "not in a bad position after the move"
    BRILLIANT_MAX_EP_BEFORE = 0.90  # "not completely winning without it"
    ACC_SCALE = 10.0
    ACC_CAP = 1.5

    def definition(self) -> dict:
        d = {k: getattr(self, k) for k in
             ("WINCHANCE_K", "EXCELLENT", "GOOD", "INACCURACY", "MISTAKE",
              "ONLY_MOVE_MARGIN", "BRILLIANT_MIN_DEPTH",
              "BRILLIANT_MIN_EP_AFTER", "BRILLIANT_MAX_EP_BEFORE",
              "ACC_SCALE", "ACC_CAP")}
        d["mate_cp"] = MATE_CP
        return d

    def wc(self, cp: Optional[int], mate: Optional[int]) -> float:
        return wc_from_cp(cp, mate, k=self.WINCHANCE_K)

    def classify(self, ctx: MoveEvalContext) -> Label:
        # before: side-to-move IS the mover; after: side-to-move is the
        # opponent -> flip cp AND mate sign for the mover's POV.
        wc_before = self.wc(ctx.evaluation.cp, ctx.evaluation.mate_in)
        after_cp = None if ctx.played_eval.cp is None else -ctx.played_eval.cp
        after_mate = None if ctx.played_eval.mate_in is None else -ctx.played_eval.mate_in
        wc_after = self.wc(after_cp, after_mate)
        loss = max(0.0, wc_before - wc_after)
        best_uci = ctx.best_move_uci
        played_best = best_uci is not None and ctx.uci == best_uci

        reason: dict = {"wc_loss": round(loss, 4)}
        if not played_best and best_uci and ctx.evaluation.pv_uci:
            reason["engine_best_uci"] = best_uci
            reason["engine_best_san"] = ctx.best_move_san
            reason["engine_line"] = " ".join(ctx.evaluation.pv_uci[:8])

        is_only = False
        if played_best and ctx.alternatives:
            alt_wc = max(self.wc(alt.evaluation.cp, alt.evaluation.mate_in)
                         for alt in ctx.alternatives)
            is_only = (wc_before - alt_wc) > self.ONLY_MOVE_MARGIN
        reason["is_only_move"] = int(is_only)

        found = ctx.found_at_depth or ctx.evaluation.first_found_depth
        if played_best:
            reason["is_best"] = 1
            if (ctx.is_sac
                    and wc_after >= self.BRILLIANT_MIN_EP_AFTER
                    and wc_before < self.BRILLIANT_MAX_EP_BEFORE):
                label = "brilliant"
                reason["brilliant_reason"] = "offered piece sacrifice that holds"
            else:
                label = "best"
        elif loss <= self.EXCELLENT:
            label = "excellent"
        elif loss <= self.GOOD:
            label = "good"
        elif loss < self.INACCURACY:
            label = "inaccuracy"
        elif loss < self.MISTAKE:
            label = "mistake"
        else:
            label = "blunder"

        return Label(
            label=label,
            cp_loss=loss,
            wc_before=wc_before, wc_after=wc_after, wc_loss=loss,
            is_only_move=is_only,
            is_sac=ctx.is_sac,
            found_at_depth=found,
            reason=reason,
        )


def accuracy_from_losses(losses, acc_scale: float = 10.0,
                         acc_cap: float = 1.5) -> float:
    """chess.com-scale accuracy (0..100) from per-move expected-points losses
    (wc_loss, mover POV). Per-move penalty = min(acc_cap, acc_scale*loss) so
    one blown position cannot zero the game; acc = 100*(1 - mean penalty).
    Constants fitted on 548 games whose archives expose per-game
    `accuracies` (D-7 calibration 2026-11-30: mad 3.98 pts, r=0.941,
    94% within +-10)."""
    pen = [min(acc_cap, acc_scale * max(0.0, l)) for l in losses]
    if not pen:
        return 0.0
    return 100.0 * (1.0 - sum(pen) / len(pen))


def policy_hash(policy: LabelPolicy) -> str:
    return hashlib.sha256(
        json.dumps(policy.definition(), sort_keys=True).encode()).hexdigest()
