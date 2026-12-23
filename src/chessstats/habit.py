"""Habit layer (D-10): position families we handle badly.

Deterministic part lives here: a hand-written, auditable descriptor per
position (piece counts, material, pawn structure, safety, space, phase,
pins, forks, trapped pieces, king-zone shield) -> embedding model from
Settings (position_embedding) -> k-means clusters
(habit_cluster / habit_membership, fit keyed by model+k). The embedding is a
*similarity coordinate* for clustering only; every number the UI shows comes
from SQL over move_label. Naming clusters (LLM) is phase 4 — label_hint stays
NULL and the frontend renders a centroid-derived tagline instead.

Descriptors are rendered in side-to-move POV (mirror-neutral): a hanging queen
describes the same pattern whether you are white or black, so the same blunder
family clusters across colors.
"""
from __future__ import annotations

import json
import sqlite3
import struct
import time
import urllib.request

import chess
import numpy as np
from sklearn.cluster import MiniBatchKMeans

from .report import chat
from . import gameno
from . import llm_config
from . import purge

BATCH = 64

# semantic version of describe(): stored in position_embedding.dver, vectors
# whose dver disagrees are stale and re-embedded. Bump on ANY descriptor change.
DESCRIBE_V = 1

VAL = {"p": 1, "n": 3, "b": 3, "r": 5, "q": 9, "k": 0}

# centroid tags: which descriptor slot is furthest above corpus mean
TAG_SLOTS = {
    "hangQ": "hanging queen", "hangR": "hanging rook", "hangB": "hanging bishop",
    "hangN": "hanging knight", "hangP": "hanging pawn",
    "chk": "in check", "attQ": "queen attack", "attR": "rook attack",
    "attB": "bishop attack", "attN": "knight attack", "attP": "pawn attack",
    "loose": "loose pieces", "mat": "material",
    "kingExp": "exposed king",
    "ph_opening": "opening", "ph_middlegame": "middlegame", "ph_endgame": "endgame",
    "pass": "passed pawns", "iso": "isolated pawns", "doub": "doubled pawns",
    "king": "king pressure", "space": "space", "center": "center",
    "crown": "crowned pieces", "deficit": "material", "surplus": "material",
    "fork": "forked pieces", "pin": "pinned pieces", "trapped": "trapped piece",
    "forkK": "fork on king", "back": "bare king, back rank",
    "shield": "king without shield", "pawnA": "advanced passed pawns",
}


def describe(fen: str) -> str | None:
    """One-line descriptor of a position, side-to-move POV. None if illegal or
    terminal (game-over FENs carry no decision to cluster). Slots: material,
    hanging/attacked pieces, check, pins, fork threats, trapped pieces,
    pawn structure incl. advanced passers, king-zone shield, back-rank
    weakness, space, center, phase. Bump DESCRIBE_V on any semantic change —
    the vector cache stores it and re-embeds when it disagrees."""
    try:
        board = chess.Board(fen)
        board.status()
    except ValueError:
        return None
    if board.is_game_over():
        return None

    stm, opp = board.turn, not board.turn
    mat = 0
    counts = {}
    for pt, letter in ((chess.PAWN, "p"), (chess.KNIGHT, "n"), (chess.BISHOP, "b"),
                       (chess.ROOK, "r"), (chess.QUEEN, "q")):
        counts[letter] = len(board.pieces(pt, stm)) - len(board.pieces(pt, opp))
        mat += VAL[letter] * counts[letter]

    own = board.piece_map()
    # attack masks: one pass, drives hanging + pins/forks/trapped below
    # (separate SquareSets: |= mutates in place, chained init aliases them)
    stm_att = chess.SquareSet()
    opp_att = chess.SquareSet()
    targets = chess.SquareSet()           # stm non-king pieces: fork bait
    for sq, piece in own.items():
        att = board.attacks(sq)
        if piece.color == stm:
            stm_att |= att
            if piece.piece_type != chess.KING:
                targets |= chess.BB_SQUARES[sq]
        else:
            opp_att |= att
    hang = {"q": 0, "r": 0, "b": 0, "n": 0, "p": 0}
    loose = 0
    for sq, piece in own.items():
        if piece.color != stm or piece.piece_type == chess.KING:
            continue
        bb = chess.BB_SQUARES[sq]
        if opp_att & bb and not stm_att & bb:
            hang[piece.symbol().lower()] += 1
            loose += 1
    chk = 1 if board.is_check() else 0

    attacked_theirs = {"q": 0, "r": 0, "b": 0, "n": 0, "p": 0}
    for sq, piece in own.items():
        if piece.color == opp and piece.piece_type != chess.KING:
            if board.is_attacked_by(stm, sq):
                attacked_theirs[piece.symbol().lower()] += 1

    # tactical geometry: absolute pins (is_pinned(piece's color, square)), the
    # strongest enemy fork threat (one enemy piece hitting 2+ stm pieces incl.
    # king), and stm non-pawn pieces attacked with no square to retreat to
    king_sq = board.king(stm)
    pins = 0
    king_bb = chess.BB_SQUARES[king_sq] if king_sq is not None else chess.BB_EMPTY
    fork = fork_k = 0
    trapped = 0
    for sq, piece in own.items():
        if piece.piece_type == chess.KING:
            continue
        if piece.color == opp:
            hit = len(board.attacks(sq) & (targets | king_bb))
            if board.attacks(sq) & king_bb:
                fork_k = max(fork_k, hit)        # fork touching the king
            else:
                fork = max(fork, hit)
        else:
            if board.is_pinned(stm, sq):
                pins += 1
            if piece.piece_type != chess.PAWN:
                bb = chess.BB_SQUARES[sq]
                if opp_att & bb and not (board.attacks(sq) & ~opp_att
                                         & ~board.occupied_co[stm]):
                    trapped += 1

    # pawn structure (stm POV)
    passed = isolated = doubled = advanced = 0
    pawns_by_file: dict[int, list[int]] = {}
    for sq in chess.SQUARES:
        p = board.piece_at(sq)
        if p and p.color == stm and p.piece_type == chess.PAWN:
            pawns_by_file.setdefault(chess.square_file(sq), []).append(sq)
    for file_a, sqs in pawns_by_file.items():
        for sq in sqs:
            rank = chess.square_rank(sq)
            passed_pawn = True
            for f2 in (file_a - 1, file_a, file_a + 1):
                if not 0 <= f2 < 8:
                    continue
                for r2 in range(8):
                    if (stm and r2 <= rank) or (not stm and r2 >= rank):
                        continue
                    p2 = board.piece_at(chess.square(f2, r2))
                    if p2 and p2.color == opp and p2.piece_type == chess.PAWN:
                        passed_pawn = False
                        break
                if not passed_pawn:
                    break
            if passed_pawn:
                passed += 1
                if rank >= 4 if stm else rank <= 3:   # passer deep in enemy half
                    advanced += 1
        if not pawns_by_file.get(file_a - 1) and not pawns_by_file.get(file_a + 1):
            isolated += len(sqs)
        if len(sqs) > 1:
            doubled += len(sqs) - 1

    # king safety: attacker/defender density on the 8 squares around stm king
    k_atk = k_def = 0
    if king_sq is not None:
        rank, file_a = chess.square_rank(king_sq), chess.square_file(king_sq)
        for dr in (-1, 0, 1):
            for df in (-1, 0, 1):
                if df == 0 and dr == 0:
                    continue
                r2, f2 = rank + dr, file_a + df
                if 0 <= r2 < 8 and 0 <= f2 < 8:
                    sq2 = chess.square(f2, r2)
                    if board.is_attacked_by(opp, sq2):
                        k_atk += 1
                    if board.is_attacked_by(stm, sq2):
                        k_def += 1
    no_rights = not (board.has_kingside_castling_rights(stm)
                     or board.has_queenside_castling_rights(stm))
    # pawn shield (3 squares in front of the stm king) + back-rank confinement
    # (king on home rank, same-rank neighbours all blocked by own pieces AND
    # the pawn ring in front is broken: the geometry a back-rank mate needs)
    pawn_stm = sum(len(sqs) for sqs in pawns_by_file.values())
    shield = 0
    back = 0
    if king_sq is not None:
        kr, kf = chess.square_rank(king_sq), chess.square_file(king_sq)
        front = kr + 1 if stm else kr - 1
        if 0 <= front < 8:
            for df in (-1, 0, 1):
                f2 = kf + df
                if 0 <= f2 < 8:
                    p = board.piece_at(chess.square(f2, front))
                    if p and p.color == stm and p.piece_type == chess.PAWN:
                        shield += 1
        home = 0 if stm else 7
        if kr == home:
            nb = [chess.square(kf + df, kr) for df in (-1, 1) if 0 <= kf + df < 8]
            if nb and all((q := board.piece_at(s)) is not None and q.color == stm
                          for s in nb):
                back = 1
    center = sum(1 for sq in (chess.D4, chess.E4, chess.D5, chess.E5)
                 if (p := board.piece_at(sq)) and p.color == stm)
    phase = "opening" if len(own) >= 28 else ("middlegame" if len(own) >= 16 else "endgame")
    space = sum(1 for sq in chess.SQUARES
                if board.piece_at(sq) is None and board.is_attacked_by(stm, sq))

    n_pc = len(own)
    parts = []

    def put(name: str, val: float) -> None:
        v = round(val / n_pc, 3)
        if v:
            parts.append(f"{name}:{v:+g}")

    put("mat", mat)
    if mat >= 3:
        parts.append("surplus:1")
    if mat <= -3:
        parts.append("deficit:1")
    put("crown", counts["q"] + counts["r"])
    put("hangQ", hang["q"]); put("hangR", hang["r"]); put("hangB", hang["b"])
    put("hangN", hang["n"]); put("hangP", hang["p"]); put("loose", loose)
    put("attQ", attacked_theirs["q"]); put("attR", attacked_theirs["r"])
    put("attB", attacked_theirs["b"]); put("attN", attacked_theirs["n"])
    put("attP", attacked_theirs["p"])
    if chk:
        parts.append("chk:1")
    put("pass", passed); put("iso", isolated); put("doub", doubled)
    put("pawnA", advanced)
    if pins:
        parts.append(f"pin:{pins}")
    if fork >= 2:
        parts.append(f"fork:{fork}")
    if fork_k >= 2:
        parts.append("forkK:1")
    if trapped:
        parts.append(f"trapped:{trapped}")
    if no_rights and king_sq is not None and shield == 0 and pawn_stm >= 2 \
            and len(own) >= 16:                  # middlegame king with no pawn cover
        parts.append("shield:1")
    if back and shield <= 1:
        parts.append("back:1")
    put("space", space); put("center", center)
    put("king", (k_atk - k_def) if no_rights else 0)
    if k_atk >= 4 and no_rights:
        parts.append("kingExp:1")
    parts.append(f"ph_{phase}:1")
    return " ".join(parts)


def embed_model(conn: sqlite3.Connection) -> str:
    """Embedding model the position_embedding/cluster caches are keyed by —
    Settings > env > default. Vectors from a DIFFERENT model are a different
    space, so every cache lookup filters on exactly this value."""
    return llm_config.resolve(conn)["embed_model"]


def embed_texts(texts: list[str], url: str | None = None,
                model: str | None = None) -> list[list[float]]:
    """Embeddings endpoint client: Ollama-native /api/embed or OpenAI-compat
    /v1/embeddings (llama.cpp `llama serve --embedding`) — the request shape
    is identical, only the response differs. conn-less callers (scripts,
    tests) resolve url/model from the env layer."""
    if url is None or model is None:
        cfg = llm_config.env_defaults()
        url = cfg["embed_url"] if url is None else url
        model = cfg["embed_model"] if model is None else model
    req = urllib.request.Request(url,
        data=json.dumps({"model": model, "input": texts}).encode(),
        headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as resp:
        payload = json.load(resp)
    if "data" in payload:  # OpenAI-compat: {"data":[{"embedding":...,"index":n}]}
        return [d["embedding"] for d in
                sorted(payload["data"], key=lambda d: d.get("index", 0))]
    return payload["embeddings"]  # Ollama-native: {"embeddings": [[...], ...]}


def _pack(vec) -> bytes:
    return struct.pack(f"<{len(vec)}f", *[float(x) for x in vec])


def embed_positions(conn: sqlite3.Connection, position_ids: list[int]) -> int:
    """Embed (id, fen) pairs missing from position_embedding for the CURRENT
    embed model; returns new rows. Empty embed_url = embeddings disabled
    (like CHESSSTATS_EMBED_URL="" before settings existed)."""
    cfg = llm_config.resolve(conn)
    model, url = cfg["embed_model"], cfg["embed_url"]
    if not url:
        return 0
    todo = []
    for pid in position_ids:
        have = conn.execute(
            "SELECT 1 FROM position_embedding WHERE position_id=? AND model=?"
            " AND dver=?", (pid, model, DESCRIBE_V)).fetchone()
        if not have:
            row = conn.execute("SELECT fen FROM position WHERE id=?", (pid,)).fetchone()
            if row:
                desc = describe(row["fen"])
                if desc is not None:
                    todo.append((pid, desc))
    n = 0
    for i in range(0, len(todo), BATCH):
        chunk = todo[i:i + BATCH]
        vecs = embed_texts([d for _, d in chunk], url=url, model=model)
        for (pid, _), vec in zip(chunk, vecs):
            conn.execute(
                "INSERT OR REPLACE INTO position_embedding"
                " (position_id, model, vector, dim, dver) VALUES (?,?,?,?,?)",
                (pid, model, _pack(vec), len(vec), DESCRIBE_V))
        n += len(chunk)
        conn.commit()
    return n


def _vectors(conn: sqlite3.Connection, position_ids: list[int]):
    model = embed_model(conn)
    ids, mat = [], []
    for pid in position_ids:
        row = conn.execute(
            "SELECT vector FROM position_embedding WHERE position_id=? AND model=?"
            " AND dver=?", (pid, model, DESCRIBE_V)).fetchone()
        if not row:
            continue
        vec = struct.unpack(f"<{len(row['vector']) // 4}f", row["vector"])
        ids.append(pid)
        mat.append(vec)
    return ids, np.asarray(mat, dtype=np.float32)


def _tokens(desc: str) -> dict[str, int]:
    out: dict[str, int] = {}
    for tok in desc.split(" "):
        key = tok.split(":")[0]
        out[key] = out.get(key, 0) + 1
    return out


def _tagline(member_tok: dict[str, int], n: int, base: dict[str, int], nc: int) -> str:
    """Deterministic name: the TAG_SLOTS tokens most over-represented in the
    cluster vs the clustered corpus (lift > 1.3)."""
    lift = sorted(
        ((member_tok.get(t, 0) / max(n, 1)) / max(base.get(t, 0) / max(nc, 1), 1e-6), t)
        for t in set(list(member_tok) + list(base)))
    tags = [TAG_SLOTS[t] for l, t in lift[-4:] if t in TAG_SLOTS and l > 1.3]
    return ", ".join(tags) if tags else "general positions"


def fit_clusters(conn: sqlite3.Connection, position_ids: list[int], k: int = 14):
    """k-means over embedded positions; replaces prior fit for (model, k).
    label_hint = deterministic over-representation tagline (LLM naming, phase
    4, may overwrite it later)."""
    ids, X = _vectors(conn, position_ids)
    if len(ids) < 4 * k:
        raise ValueError(f"need >= {4*k} embedded positions, got {len(ids)}")
    model = embed_model(conn)
    km = MiniBatchKMeans(n_clusters=k, n_init=4, random_state=0, batch_size=256)
    labels = km.fit_predict(X)
    # token corpora for taglines (describe is cheap; one pass over ids)
    toks = {}
    for pid in ids:
        fen = conn.execute("SELECT fen FROM position WHERE id=?", (pid,)).fetchone()["fen"]
        d = describe(fen)
        if d:
            toks[pid] = _tokens(d)
    base: dict[str, int] = {}
    for c in toks.values():
        for t, v in c.items():
            base[t] = base.get(t, 0) + v
    nc = len(toks)
    member_tok = [dict() for _ in range(k)]
    for pid, l in zip(ids, labels):
        for t, v in toks.get(pid, {}).items():
            member_tok[int(l)][t] = member_tok[int(l)].get(t, 0) + v

    fit_utc = int(time.time() * 1000)
    conn.execute("BEGIN")
    old = [r["id"] for r in conn.execute(
        "SELECT id FROM habit_cluster WHERE model=? AND k=?", (model, k))]
    if old:
        conn.executemany("DELETE FROM habit_membership WHERE cluster_id=?",
                         [(cid,) for cid in old])
        conn.executemany("DELETE FROM habit_cluster WHERE id=?", [(cid,) for cid in old])
    sizes = [int((labels == j).sum()) for j in range(k)]
    cids = []
    for j in range(k):
        cur = conn.execute(
            "INSERT INTO habit_cluster (model, k, fit_utc, label_hint, centroid, dim)"
            " VALUES (?,?,?,?,?,?)",
            (model, k, fit_utc, _tagline(member_tok[j], sizes[j], base, nc),
             _pack(km.cluster_centers_[j]), X.shape[1]))
        cids.append(cur.lastrowid)
    conn.executemany(
        "INSERT OR REPLACE INTO habit_membership (position_id, cluster_id, distance)"
        " VALUES (?,?,?)",
        [(pid, cids[int(l)], float(np.linalg.norm(X[i] - km.cluster_centers_[l])))
         for i, (pid, l) in enumerate(zip(ids, labels))])
    conn.commit()
    return cids


def player_position_ids(conn: sqlite3.Connection, account: str) -> list[int]:
    """Played positions where `account` had to decide (deduped by fen table)."""
    from .stats import _self_player
    me = _self_player(conn, account)
    return [r["pid"] for r in conn.execute(
        """SELECT DISTINCT m.played_position_id AS pid
           FROM move m
           JOIN game g ON g.id=m.game_id
           JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
           WHERE gp.player_id=?""", (me,))]


def fit_account(conn: sqlite3.Connection, account: str, k: int = 14) -> dict:
    ids = player_position_ids(conn, account)
    if not llm_config.resolve(conn)["embed_url"]:
        # embeddings disabled (Settings embed_url="" or CHESSSTATS_EMBED_URL=""):
        # nothing to fit — refresh treats this as a note, not a failure
        return {"positions": len(ids), "embedded": 0, "clusters": 0,
                "disabled": True}
    # embedding retention on (Settings → storage): positions that only
    # ever appear in past-window games must STAY un-embedded, or the daily
    # sweep and the refresh would fight each other every day. Patterns
    # then describe the in-window corpus. Same cutoff rule: purge.retention_cut.
    cut = purge.retention_cut(conn)
    if cut is not None:
        past = set(purge.positions_past_window(conn, cut, embedded_only=False))
        ids = [pid for pid in ids if pid not in past]
    embedded = embed_positions(conn, ids)
    cids = fit_clusters(conn, ids, k=k)
    return {"positions": len(ids), "embedded": embedded, "clusters": len(cids)}


def _own_moves(conn: sqlite3.Connection, me: int, pol: int) -> dict:
    """All labeled moves the account itself played under `pol` — the single
    baseline every pattern rate is compared against (payload, page, cards)."""
    from .stats import ACC_SQL
    r = conn.execute(
        f"""SELECT COUNT(*) n,
                   SUM(CASE WHEN ml.label IN ('blunder','mistake') THEN 1 ELSE 0 END) big,
                   SUM(COALESCE(ml.wc_loss, 0.0)) wc,
                   {ACC_SQL} acc
            FROM move m
            JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            JOIN game g ON g.id=m.game_id
            JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            WHERE gp.player_id=?""", (pol, me)).fetchone()
    n, big = r["n"] or 0, r["big"] or 0
    return {"moves": n, "big": big,
            "big_rate": round(100 * big / n, 1) if n else 0.0,
            "accuracy": round(r["acc"], 1) if r["acc"] is not None else None,
            "damage": round(100.0 * (r["wc"] or 0.0), 1)}


def habits(conn: sqlite3.Connection, account: str, policy: str,
           big_only: bool = False) -> list[dict]:
    """Per-cluster quality stats for `account`. Big-error rate = share of the
    player's moves in that cluster's positions that are blunder/mistake."""
    from .stats import ACC_SQL, _self_player, _policy  # same joins
    me, pol = _self_player(conn, account), _policy(conn, policy)
    model = embed_model(conn)
    out = []
    clusters = conn.execute(
        "SELECT id, k, label_hint FROM habit_cluster WHERE model=? ORDER BY id",
        (model,)).fetchall()
    if not clusters:
        return out
    cids = [cl["id"] for cl in clusters]
    # membership counts per cluster (one grouped query instead of N)
    pos_q = ",".join("?" * len(cids))
    pos_n = {r["cluster_id"]: r["n"] for r in conn.execute(
        f"SELECT cluster_id, COUNT(*) AS n FROM habit_membership"
        f" WHERE cluster_id IN ({pos_q}) GROUP BY cluster_id", cids)}
    # label counts + top blunder/mistake samples per cluster in two grouped
    # queries instead of 2N. rn keeps the exact per-cluster semantics of the
    # old LIMIT 4 (ORDER BY wc_loss DESC): row_number over wc_loss DESC with
    # the same tie order (join order), cut at 4 in Python.

    counts_rows = conn.execute(
        f"""SELECT hm.cluster_id AS cid, ml.label AS label, COUNT(*) AS n
            FROM move m
            JOIN habit_membership hm ON hm.position_id=m.played_position_id
                 AND hm.cluster_id IN ({pos_q})
            JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            JOIN game g ON g.id=m.game_id
            JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            WHERE gp.player_id=? GROUP BY hm.cluster_id, ml.label""",
        (*cids, pol, me)).fetchall()
    samples_rows = conn.execute(
        f"""WITH cand AS (
                SELECT hm.cluster_id AS cid, pos.fen, m.san, ml.label,
                       g.id AS game_id, m.ply,
                       ROW_NUMBER() OVER (PARTITION BY hm.cluster_id
                           ORDER BY ml.wc_loss DESC) AS rn
                FROM move m
                JOIN habit_membership hm ON hm.position_id=m.played_position_id
                     AND hm.cluster_id IN ({pos_q})
                JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
                JOIN position pos ON pos.id=m.played_position_id
                JOIN game g ON g.id=m.game_id
                JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                     (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
                WHERE gp.player_id=? AND ml.label IN ('blunder','mistake')
            )
            SELECT cid, fen, san, label, game_id, ply FROM cand
            WHERE rn <= 4 ORDER BY cid, rn""", (*cids, pol, me)).fetchall()
    samples_by_cid: dict[int, list[dict]] = {}
    nums = gameno.numbering(conn, me)
    for r in samples_rows:
        samples_by_cid.setdefault(r["cid"], []).append(
            {"fen": r["fen"], "san": r["san"], "label": r["label"],
             "game_id": r["game_id"], "my_game_no": nums.get(r["game_id"]),
             "ply": r["ply"]})
    counts_by_cid: dict[int, dict[str, int]] = {}
    for r in counts_rows:
        counts_by_cid.setdefault(r["cid"], {})[r["label"]] = r["n"]
    agg_by_cid = {r["cid"]: r for r in conn.execute(
        f"""SELECT hm.cluster_id AS cid,
                   SUM(COALESCE(ml.wc_loss, 0.0)) AS wc,
                   {ACC_SQL} AS acc
            FROM move m
            JOIN habit_membership hm ON hm.position_id=m.played_position_id
                 AND hm.cluster_id IN ({pos_q})
            JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            JOIN game g ON g.id=m.game_id
            JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            WHERE gp.player_id=? GROUP BY hm.cluster_id""",
        (*cids, pol, me))}
    for cl in clusters:
        cid, k = cl["id"], cl["k"]
        counts = counts_by_cid.get(cid, {})
        tot = sum(counts.values())
        big = counts.get("blunder", 0) + counts.get("mistake", 0)
        if tot == 0 or (big_only and big == 0):
            continue
        agg = agg_by_cid.get(cid)
        out.append({
            "cluster_id": cid, "k": k, "positions": pos_n.get(cid, 0),
            "moves": tot, "big": big,
            "big_rate": round(100 * big / tot, 1),
            "accuracy": round(agg["acc"], 1) if agg and agg["acc"] is not None else None,
            "damage": round(100.0 * (agg["wc"] or 0.0), 1) if agg else 0.0,
            "labels": counts,
            "tagline": cl["label_hint"] or "general positions",
            "samples": samples_by_cid.get(cid, []),
        })
    out.sort(key=lambda d: (-d["damage"], -d["big_rate"], -d["big"]))
    return out


def patterns(conn: sqlite3.Connection, account: str, policy: str,
             big_only: bool = False) -> dict:
    """Patterns page payload: clusters + one summary computed against the
    account's own moves (same baseline as the LLM report) and coverage info
    (clusters vs analyzed games, last embed error)."""
    from .stats import _self_player, _policy
    me, pol = _self_player(conn, account), _policy(conn, policy)
    model = embed_model(conn)
    cl = habits(conn, account, policy, big_only=big_only)
    own = _own_moves(conn, me, pol)
    fit_row = conn.execute(
        "SELECT MAX(fit_utc) f FROM habit_cluster WHERE model=?",
        (model,)).fetchone()
    fit = fit_row["f"] if fit_row else None
    pos_row = conn.execute(
        """SELECT COUNT(*) n FROM habit_membership hm
           JOIN habit_cluster hc ON hc.id=hm.cluster_id AND hc.model=?""",
        (model,)).fetchone()
    types_row = conn.execute(
        "SELECT COUNT(*) n FROM habit_cluster WHERE model=?", (model,)).fetchone()
    clustered = conn.execute(
        """SELECT COUNT(*) n FROM move m
           JOIN habit_membership hm ON hm.position_id=m.played_position_id
           JOIN habit_cluster hc ON hc.id=hm.cluster_id AND hc.model=?
           JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
           JOIN game g ON g.id=m.game_id
           JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
           WHERE gp.player_id=?""", (model, pol, me)).fetchone()
    games = conn.execute(
        """SELECT COUNT(DISTINCT g.id) n, MAX(g.start_utc) latest
           FROM move m
           JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
           JOIN game g ON g.id=m.game_id
           JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
           WHERE gp.player_id=?""", (pol, me)).fetchone()
    missing = 0
    if fit is not None:
        missing = conn.execute(
            """SELECT COUNT(DISTINCT g.id) n
               FROM move m
               JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
               JOIN game g ON g.id=m.game_id
               JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                    (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
               WHERE gp.player_id=? AND g.start_utc > ?""",
            (pol, me, fit)).fetchone()["n"]
    else:
        missing = games["n"]
    embed_error = None
    job = conn.execute(
        "SELECT cursor FROM job WHERE kind='fetch' ORDER BY id DESC LIMIT 1"
    ).fetchone()
    if job and job["cursor"]:
        try:
            note = json.loads(job["cursor"]).get("habit")
        except (ValueError, TypeError):
            note = None
        if isinstance(note, str) and note and note != "disabled":
            embed_error = note
    return {"clusters": cl, "summary": {
        "fit_utc": fit,
        "latest_game_utc": games["latest"],
        "missing_games": missing,
        "moves": own["moves"], "big": own["big"],
        "big_rate": own["big_rate"], "accuracy": own["accuracy"],
        "damage": own["damage"],
        "types": types_row["n"], "positions": pos_row["n"],
        "clustered_moves": clustered["n"],
        "embed_url_set": bool(llm_config.resolve(conn)["embed_url"]),
        "embed_error": embed_error,
    }}


def cluster_for_position(conn: sqlite3.Connection, position_id: int) -> list[dict]:
    """Which habit clusters a game's positions fall into (for the viewer's
    'this position belongs to pattern X' hint)."""
    return [dict(r) for r in conn.execute(
        """SELECT hm.cluster_id AS cluster_id, hc.label_hint AS label_hint,
                  hm.distance AS distance
           FROM habit_membership hm JOIN habit_cluster hc ON hc.id=hm.cluster_id
           WHERE hm.position_id=? AND hc.model=?
           ORDER BY hm.distance""", (position_id, embed_model(conn)))]


# ---------------------------------------------------------------- LLM layer
# Clustering stays deterministic (embedding + k-means); naming, diagnosis and
# the training plan are LLM narration over the same SQL facts (D-19). The
# analysis model is Qwen Flash (report.chat default endpoint) — never the
# local Mac model; the embedding model (Settings: embed_model) only
# vectorizes for k-means.

PATTERN_SYSTEM = """You are a chess coach analyzing WHERE in the game the \
player makes mistakes, using situation clusters produced by an embedding + \
k-means fit over the positions this player reached. The JSON below is final \
ground truth — every count, rate, accuracy and engine line — and you never \
dispute it. The cluster NAMES are rough keyword tags; you may rename each \
cluster in one plain phrase (e.g. "loose pieces in the middlegame").

Write in markdown:
- Line 1: a report title of at most 8 words (plain text, no markdown).
- `## Your weaknesses in order of damage` — the 3 clusters that cost the \
most win-chance points (weigh big_rate by move volume). For each: what the \
engine alternatives show you kept missing (cite the given examples by game \
and ply, and name the missed resource from the engine line), the recurring \
thinking error behind it, and how much it costs (use the given numbers).
- `## Your strengths` — the 1-3 clusters with the best accuracy, stating \
what you already do right there, so the diagnosis is balanced and honest.
- `## How to train this` — at most 3 concrete drills, each anchored in a \
named weakness (e.g. "before every move in open middlegames: check every \
loose piece for attacks in one glance"). No generic advice the data does \
not support.
Total 350-550 words. Second person. No praise padding, no disclaimers."""


def _payload_signature(p: dict) -> tuple:
    """What the report was written against: baseline + per-cluster numbers.
    A re-fit on identical data yields the same signature (refresh re-fits on
    every sync, so a bare fit_utc mismatch would stale the report forever)."""
    return (p.get("moves"), p.get("baseline_big_rate"),
            tuple((c.get("name"), c.get("positions"), c.get("moves"),
                   c.get("big"), c.get("big_rate"))
                  for c in p.get("clusters", [])))


def cached_habit_report(conn: sqlite3.Connection, account: str) -> dict | None:
    """Latest stored pattern report for the account; stale=True when the
    stored snapshot no longer matches the current payload (new fit on
    different data, new games, or baseline definition change)."""
    from .stats import _self_player
    me = _self_player(conn, account)
    r = conn.execute(
        """SELECT hc.player_id AS player_id, hc.model AS model, hc.title AS title,
                  hc.body_md AS body_md, hc.fit_utc AS fit_utc,
                  hc.updated_utc AS updated_utc, hc.stats_payload AS stats_payload
           FROM habit_coach hc WHERE hc.player_id=? AND hc.lang=?""",
        (me, llm_config.current_language(conn, me))).fetchone()
    if not r:
        return None
    fit = conn.execute(
        "SELECT MAX(fit_utc) f FROM habit_cluster WHERE model=?",
        (embed_model(conn),)).fetchone()["f"]
    out = dict(r)
    snap_raw = out.pop("stats_payload", None)
    snap = None
    if snap_raw:
        try:
            snap = json.loads(snap_raw)
        except (ValueError, TypeError):
            snap = None
    stale = True
    if snap is not None:
        stale = r["fit_utc"] != fit
        if not stale:
            # baseline-definition / new-games check
            from .stats import _policy
            own = _own_moves(conn, me, _policy(conn, "chesscom_like_v2"))
            if (snap.get("moves") != own["moves"]
                    or snap.get("baseline_big_rate") != own["big_rate"]):
                stale = True
        if stale:
            # a re-fit on identical data produces the same payload — the
            # report stays valid
            try:
                fresh = pattern_payload(conn, account, "chesscom_like_v2")
            except Exception:
                fresh = None
            if fresh is not None and _payload_signature(snap) == _payload_signature(fresh):
                stale = False
    out["stale"] = stale
    return out


def pattern_payload(conn: sqlite3.Connection, account: str,
                    policy: str) -> dict:
    """Deterministic facts for the pattern report: per-cluster stats + the
    costliest examples with their engine alternatives."""
    from .explain import line_to_san
    from .stats import ACC_SQL, _self_player, _policy
    me, pol = _self_player(conn, account), _policy(conn, policy)
    latest = conn.execute(
        "SELECT k, MAX(fit_utc) f FROM habit_cluster WHERE model=?",
        (embed_model(conn),)).fetchone()
    fit = latest["f"] if latest else None
    if not fit:
        raise LookupError("no pattern fit yet — analyze games first")

    def joins(cid: int, extra: str = "") -> str:
        """my labeled moves inside one cluster (extra: more joins/filters before WHERE)"""
        return f"""FROM move m
            JOIN habit_membership hm ON hm.position_id=m.played_position_id
                 AND hm.cluster_id={cid}
            JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id={pol}
            JOIN game g ON g.id=m.game_id
            JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            {extra}
            WHERE gp.player_id={me}"""

    own = _own_moves(conn, me, pol)
    mv_tot, baseline = own["moves"], own["big_rate"]

    clusters = []
    for cl in conn.execute(
            "SELECT id, label_hint FROM habit_cluster WHERE model=? AND fit_utc=?"
            " ORDER BY id", (embed_model(conn), fit)):
        cid = cl["id"]
        pos_n = conn.execute(
            "SELECT COUNT(*) n FROM habit_membership WHERE cluster_id=?", (cid,)).fetchone()["n"]
        agg = conn.execute(
            f"""SELECT COUNT(*) n,
                       SUM(CASE WHEN ml.label='blunder' THEN 1 ELSE 0 END) bl,
                       SUM(CASE WHEN ml.label='mistake' THEN 1 ELSE 0 END) ms,
                       SUM(COALESCE(ml.wc_loss, 0.0)) wc_sum,
                       AVG(ml.wc_loss) wc_avg,
                       {ACC_SQL} acc
                {joins(cid)}""").fetchone()
        if not agg["n"]:
            continue
        pjoin = "JOIN position pp ON pp.id=m.played_position_id"
        phases = {}
        for r in conn.execute(
                f"""SELECT CASE WHEN pp.piece_count>=28 THEN 'opening'
                                WHEN pp.piece_count>=16 THEN 'middlegame'
                                ELSE 'endgame' END ph,
                            COUNT(*) n,
                            SUM(CASE WHEN ml.label='blunder' THEN 1 ELSE 0 END) bl,
                            SUM(CASE WHEN ml.label='mistake' THEN 1 ELSE 0 END) ms
                    {joins(cid, pjoin)}
                    GROUP BY ph"""):
            phases[r["ph"]] = {"moves": r["n"], "blunders": r["bl"], "mistakes": r["ms"]}
        examples = []
        for r in conn.execute(
                f"""SELECT m.game_id AS game_id, m.ply AS ply, m.san AS san,
                           ml.label AS label, ml.wc_loss AS wc_loss,
                           pp.fen AS before_fen,
                           json_extract(ml.reason,'$.engine_best_san') AS best_san,
                           (SELECT ev.pv FROM evaluation ev
                            WHERE ev.position_id=m.played_position_id AND ev.multipv=1
                            LIMIT 1) AS pv
                    {joins(cid, pjoin)}
                      AND ml.label IN ('blunder','mistake')
                    ORDER BY ml.wc_loss DESC LIMIT 5"""):
            line = None
            if r["pv"]:
                try:
                    line = line_to_san(r["before_fen"], " ".join(r["pv"].split()[:4]))
                except Exception:
                    line = None
            examples.append({
                "game": r["game_id"], "ply": r["ply"], "san": r["san"],
                "label": r["label"],
                "wc_loss_pct": round(100.0 * (r["wc_loss"] or 0.0), 1),
                "engine_best_san": r["best_san"], "engine_line": line})
        big = (agg["bl"] or 0) + (agg["ms"] or 0)
        clusters.append({
            "id": cid, "name": cl["label_hint"] or "general positions",
            "positions": pos_n, "moves": agg["n"],
            "accuracy": round(agg["acc"], 1) if agg["acc"] is not None else None,
            "blunders": agg["bl"], "mistakes": agg["ms"], "big": big,
            "big_rate": round(100 * big / agg["n"], 1),
            "avg_wc_loss_pct": round(100.0 * (agg["wc_avg"] or 0.0), 2),
            # damage = total win-chance points bled in this family, not rate
            "damage": round(100.0 * (agg["wc_sum"] or 0.0), 1),
            "phases": phases, "examples": examples})
    clusters.sort(key=lambda c: (-c["damage"], -c["big_rate"]))
    return {"fit_utc": fit, "moves": mv_tot,
            "baseline_big_rate": round(baseline or 0.0, 1), "clusters": clusters}


def habit_report(conn: sqlite3.Connection, account: str,
                 policy: str = "chesscom_like_v2", force: bool = False) -> dict:
    """Qwen-Flash diagnosis over pattern_payload; cached in habit_coach per
    (player, cluster fit). force regenerates; otherwise a cached report whose
    fit is current returns without an LLM call."""
    from .coach import _strip_fences
    from .stats import _self_player
    me = _self_player(conn, account)
    payload = pattern_payload(conn, account, policy)
    lang = llm_config.current_language(conn, me)
    if not force:
        cached = cached_habit_report(conn, account)
        if cached and not cached["stale"]:
            return {**cached, "cached": True}
    user = json.dumps(payload, separators=(",", ":"))
    reply = chat([{"role": "system",
                   "content": PATTERN_SYSTEM
                               + llm_config.language_instruction(lang)},
                  {"role": "user", "content": user}],
                 conn=conn, timeout=300, max_tokens=3400, self_player_id=me,
                 purpose="patterns")
    model = llm_config.resolve(conn, me)["llm_model"]
    text = _strip_fences(reply)
    lines = text.strip().split("\n", 1)
    title = (lines[0].strip().lstrip("#").strip() or "Pattern report") if lines else "Pattern report"
    body = lines[1].strip() if len(lines) > 1 else ""
    now = int(time.time() * 1000)
    conn.execute(
        """INSERT OR REPLACE INTO habit_coach
               (player_id, model, title, body_md, stats_payload, lang,
                fit_utc, updated_utc)
           VALUES (?,?,?,?,?,?,?,?)""",
        (me, model, title, body, user, lang, payload["fit_utc"], now))
    conn.commit()
    return {"player_id": me, "model": model, "title": title, "body_md": body,
            "fit_utc": payload["fit_utc"], "updated_utc": now, "stale": False,
            "cached": False}
