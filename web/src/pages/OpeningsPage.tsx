import { useEffect, useMemo, useState } from "react";
import {
  api, type OpeningCoachRepeat, type OpeningDetail, type OpeningList,
  type OpeningListLine,
} from "@/lib/api";
import { registerFr, useT } from "@/lib/i18n";
import { formatDate } from "@/lib/date";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Board } from "@/components/Board";
import { Md } from "@/components/markdown";
import { StatTile } from "@/components/StatTile";
import { OpeningRepeatPeek, RepeatThumb, repeatColor } from "@/components/viewer/OpeningMistake";
import { useActivity } from "@/components/ActivityIndicator";
import {
  ArrowLeft, Swords, TrendingUp, AlertTriangle, Target, Sparkles,
  NotebookPen, ChevronLeft, ChevronRight, ExternalLink, RefreshCw,
} from "lucide-react";

registerFr({
  "openings": "ouvertures",
  "openings — your repertoire, visualised":
    "ouvertures — votre répertoire, en images",
  "Every opening you've played, with the position where you keep going wrong. Open one to walk through the line on a board, read an explanation and write your own notes.":
    "chaque ouverture que vous avez jouée, avec la position où vous vous trompez souvent. Ouvrez-en une pour parcourir la ligne sur un échiquier, lire une explication et écrire vos propres notes.",
  "search an opening…": "chercher une ouverture…",
  "no opening matches.": "aucune ouverture ne correspond.",
  "{n} openings": "{n} ouvertures",
  "open the opening": "ouvrir l’ouverture",
  "score": "score",
  "first error": "1re erreur",
  "move {n}": "coup {n}",
  "the line": "la ligne",
  "book line": "ligne du livre",
  "your game up to the mistake": "votre partie jusqu’à l’erreur",
  "Book line from lichess openings — step through it with the buttons or click a move.":
    "ligne du livre lichess — avancez avec les boutons ou cliquez un coup.",
  "start": "début",
  "prev": "précédent",
  "next": "suivant",
  "This opening has no book line — use your game below.":
    "cette ouverture n’a pas de ligne dans le livre — utilisez votre partie ci-dessous.",
  "your repeated mistake": "votre erreur répétée",
  "move {n}: you played {san} {count}×, engine prefers {best}":
    "coup {n} : vous avez joué {san} {count}×, le moteur préfère {best}",
  "about {pct}% win chance lost on average": "≈ {pct}% de chances de victoire perdues en moyenne",
  "position & engine line": "position & ligne du moteur",
  "click the board for the full position": "cliquez l’échiquier pour la position complète",
  "explanation": "explication",
  "Explain this opening": "Expliquer cette ouverture",
  "Explain this opening to understand its ideas and your mistake in plain words.":
    "faites expliquer cette ouverture pour comprendre ses idées et votre erreur en langage simple.",
  "the coach is writing the explanation…": "le coach rédige l’explication…",
  "opening explanation ready": "explication de l’ouverture prête",
  "no explanation yet": "pas encore d’explication",
  "your documentation": "votre documentation",
  "Write what you learn about this opening — it stays in your library with the line and the explanation.":
    "écrivez ce que vous retenez de cette ouverture — c’est gardé dans votre bibliothèque avec la ligne et l’explication.",
  "write your notes here…": "vos notes ici…",
  "saved": "enregistré",
  "your games in this line": "vos parties dans cette ligne",
  "win": "victoire",
  "loss": "défaite",
  "draw": "nulle",
  "back to openings": "retour aux ouvertures",
  "on average": "en moyenne",
  "redo": "refaire",
  "Analyze on Lichess": "Analyser sur Lichess",
  "white": "blancs",
  "black": "noirs",
});

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

interface Timeline {
  key: "book" | "game";
  label: string;
  start_fen: string;
  orientation: "white" | "black";
  moves: { ply: number; san: string; fen: string }[];
}

export function OpeningsPage({ user, onOpen, initial }: {
  user: string;
  onOpen: (id: number, focusPly?: number | null) => void;
  initial?: { eco: string; name: string } | null;
}) {
  const t = useT();
  const [list, setList] = useState<OpeningList | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<{ eco: string; name: string } | null>(initial ?? null);

  useEffect(() => {
    api.openingsLibrary(user).then(setList).catch((e) => setErr(String(e)));
  }, [user]);
  useEffect(() => {
    if (initial) setSel(initial);
  }, [initial]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (list?.lines ?? []).filter((l) =>
      !needle
      || l.name.toLowerCase().includes(needle)
      || l.eco.toLowerCase().includes(needle));
  }, [list, q]);

  if (sel) {
    return (
      <OpeningDetailView
        key={`${sel.eco}-${sel.name}`}
        user={user}
        eco={sel.eco}
        name={sel.name}
        onOpen={onOpen}
        onBack={() => setSel(null)}
      />
    );
  }

  return (
    <div className="max-w-6xl mx-auto p-4 flex flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold">{t("openings — your repertoire, visualised")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("Every opening you've played, with the position where you keep going wrong. Open one to walk through the line on a board, read an explanation and write your own notes.")}
        </p>
      </div>
      <Card>
        <CardContent className="flex flex-wrap items-center gap-3 py-3">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("search an opening…")}
            className="min-w-48 flex-1 rounded-md border bg-background px-3 py-1.5 text-sm"
          />
          <span className="text-xs text-muted-foreground tabular-nums">
            {t("{n} openings", { n: filtered.length })}
          </span>
        </CardContent>
      </Card>
      {err && <p className="text-sm text-destructive">{err}</p>}
      {!list && !err && <p className="text-sm text-muted-foreground">{t("loading…")}</p>}
      {list && filtered.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("no opening matches.")}</p>
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {filtered.map((l) => (
          <OpeningCard key={`${l.eco}-${l.name}`} line={l}
                       onOpen={() => setSel({ eco: l.eco, name: l.name })} />
        ))}
      </div>
    </div>
  );
}

function OpeningCard({ line: l, onOpen }: {
  line: OpeningListLine;
  onOpen: () => void;
}) {
  const t = useT();
  const rep = l.repeat;
  return (
    <button
      type="button"
      onClick={onOpen}
      title={t("open the opening")}
      className="flex h-full w-full items-start gap-3 rounded-xl bg-card p-4 text-left text-sm text-card-foreground ring-1 ring-foreground/10 shadow-clay transition-colors hover:bg-muted/40"
    >
      {rep?.before_fen && (
        <RepeatThumb repeat={rep} className="w-24 shrink-0" />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-xs text-muted-foreground">{l.eco}</span>
          {l.has_note && (
            <span title={t("your documentation")} className="text-muted-foreground">
              <NotebookPen className="size-3" aria-hidden />
            </span>
          )}
          {l.has_explanation && (
            <span title={t("explanation")} className="text-muted-foreground">
              <Sparkles className="size-3" aria-hidden />
            </span>
          )}
        </div>
        <div className="font-medium leading-snug">{l.name}</div>
        <div className="mt-1 text-xs text-muted-foreground tabular-nums">
          {t("{n} games", { n: l.games })} · {l.score_pct}%
          {l.wrong_pct != null && (
            <>
              {" · "}
              <span style={{ color: l.wrong_pct >= 50 ? "var(--error)" : undefined }}>
                {t("go wrong")} {l.wrong_pct}%
              </span>
            </>
          )}
        </div>
        {rep && (
          <div className="mt-1 font-mono text-xs leading-tight">
            <span>{rep.san} <span className="text-muted-foreground">×{rep.count}</span></span>
            {rep.best_san && (
              <span style={{ color: "var(--success)" }}> → {rep.best_san}</span>
            )}
          </div>
        )}
      </div>
    </button>
  );
}

function OpeningDetailView({ user, eco, name, onOpen, onBack }: {
  user: string;
  eco: string;
  name: string;
  onOpen: (id: number, focusPly?: number | null) => void;
  onBack: () => void;
}) {
  const t = useT();
  const activity = useActivity();
  const [d, setD] = useState<OpeningDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [track, setTrack] = useState<"book" | "game">("book");
  const [idx, setIdx] = useState(-1);
  const [note, setNote] = useState("");
  const [noteDirty, setNoteDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [explaining, setExplaining] = useState(false);
  const [explErr, setExplErr] = useState<string | null>(null);
  const [peek, setPeek] = useState<OpeningCoachRepeat | null>(null);

  useEffect(() => {
    setD(null); setErr(null); setTrack("book"); setIdx(-1);
    setNoteDirty(false); setSavedAt(null); setExplErr(null);
    api.openingDetail(user, eco, name)
      .then((data) => {
        setD(data);
        setNote(data.doc.note_md ?? "");
        setTrack(data.book && data.book.moves.length > 0 ? "book" : "game");
      })
      .catch((e) => setErr(String(e)));
  }, [user, eco, name]);

  if (err) {
    return (
      <div className="max-w-6xl mx-auto p-4 flex flex-col gap-3">
        <Button size="sm" variant="outline" className="self-start" onClick={onBack}>
          <ArrowLeft className="size-3.5" /> {t("back to openings")}
        </Button>
        <p className="text-sm text-destructive">{err}</p>
      </div>
    );
  }
  if (!d) {
    return (
      <div className="max-w-6xl mx-auto p-4">
        <p className="text-sm text-muted-foreground">{t("loading…")}</p>
      </div>
    );
  }

  const rep = d.repeat;
  const lastColor = d.games_list[0]?.my_color ?? "white";
  const timelines: Timeline[] = [];
  if (d.book && d.book.moves.length > 0) {
    timelines.push({
      key: "book", label: t("book line"),
      start_fen: d.book.start_fen, orientation: lastColor,
      moves: d.book.moves,
    });
  }
  const seq = rep?.sequence;
  if (seq && seq.length > 0 && seq.every((s) => !!s.fen)) {
    timelines.push({
      key: "game", label: t("your game up to the mistake"),
      start_fen: START_FEN,
      orientation: rep ? repeatColor(rep) : lastColor,
      moves: seq.map((s) => ({ ply: s.ply, san: s.san, fen: s.fen as string })),
    });
  }
  const tl = timelines.find((x) => x.key === track) ?? timelines[0] ?? null;
  const curIdx = tl ? Math.min(idx, tl.moves.length - 1) : -1;
  const fen = tl ? (curIdx < 0 ? tl.start_fen : tl.moves[curIdx].fen) : null;

  async function saveNote() {
    setSaving(true);
    try {
      const r = await api.openingSaveNote(user, eco, name, note);
      setNote(r.note_md ?? "");
      setNoteDirty(false);
      setSavedAt(r.note_updated_utc);
      setD((prev) => prev && {
        ...prev,
        doc: { ...prev.doc, note_md: r.note_md, note_updated_utc: r.note_updated_utc },
      });
    } finally {
      setSaving(false);
    }
  }

  async function runExplain(regenerate: boolean) {
    setExplaining(true);
    setExplErr(null);
    try {
      const r = await activity.run({
        label: t("the coach is writing the explanation…"),
        done: t("opening explanation ready"),
        target: { kind: "tab", tab: "openings" },
      }, () => api.openingExplain(user, eco, name, regenerate));
      setD((prev) => prev && {
        ...prev,
        doc: {
          ...prev.doc,
          explanation_md: r.body_md,
          explanation_model: r.model,
          explanation_utc: r.updated_utc,
        },
      });
    } catch (e) {
      setExplErr(String(e));
    } finally {
      setExplaining(false);
    }
  }

  return (
    <div className="max-w-6xl mx-auto p-4 flex flex-col gap-4">
      <div className="flex flex-wrap items-start gap-3">
        <Button size="sm" variant="outline" onClick={onBack}>
          <ArrowLeft className="size-3.5" /> {t("back to openings")}
        </Button>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-mono text-muted-foreground">{d.eco}</div>
          <h1 className="text-lg font-semibold leading-tight">{d.name}</h1>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatTile label={t("games")} value={String(d.games)} Icon={Swords}
                  color="var(--chart-1)"
                  sub={`${d.wins} / ${d.draws} / ${d.losses}`} />
        <StatTile label={t("score")} value={`${d.score_pct}%`} Icon={TrendingUp}
                  color="var(--chart-4)" />
        <StatTile label={t("go wrong")}
                  value={d.wrong_pct != null ? `${d.wrong_pct}%` : "—"}
                  Icon={AlertTriangle} color="var(--chart-2)"
                  tone={d.wrong_pct != null && d.wrong_pct >= 50 ? "var(--error)" : undefined}
                  sub={d.wrong_games != null ? `${d.wrong_games} / ${d.games}` : undefined} />
        <StatTile label={t("first error")}
                  value={d.avg_first_error_ply != null
                    ? t("move {n}", { n: Math.floor(d.avg_first_error_ply / 2) + 1 })
                    : "—"}
                  Icon={Target} color="var(--chart-5)"
                  sub={d.avg_first_error_ply != null
                    ? `${t("on average")} · ${t(d.avg_first_error_ply % 2 === 0 ? "white" : "black")}`
                    : undefined} />
      </div>

      {/* visual line: book theory + the player's own game up to the mistake */}
      <Card>
        <CardHeader className="py-3">
          <CardTitle className="text-base">{t("the line")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {timelines.length > 1 && (
            <div className="flex flex-wrap gap-1.5">
              {timelines.map((x) => (
                <button key={x.key} type="button"
                        onClick={() => { setTrack(x.key); setIdx(-1); }}
                        className={`rounded-md px-2 py-1 text-xs font-medium ${
                          tl?.key === x.key
                            ? "bg-primary/15 text-primary"
                            : "text-muted-foreground hover:bg-muted"}`}>
                  {x.label}
                </button>
              ))}
            </div>
          )}
          {tl && fen ? (
            <div className="flex flex-col gap-4 md:flex-row">
              <div className="mx-auto w-full max-w-[300px] md:mx-0 md:w-[300px] md:shrink-0">
                <Board fen={fen} orientation={tl.orientation} marks={null} />
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-3">
                <div className="flex flex-wrap items-center gap-1 font-mono text-xs">
                  <button type="button" onClick={() => setIdx(-1)}
                          className={`rounded px-1.5 py-0.5 ${
                            curIdx < 0 ? "bg-primary/15 text-primary" : "hover:bg-muted"}`}>
                    {t("start")}
                  </button>
                  {tl.moves.map((m, i) => (
                    <button key={m.ply} type="button" onClick={() => setIdx(i)}
                            className={`rounded px-1.5 py-0.5 ${
                              curIdx === i ? "bg-primary/15 text-primary" : "hover:bg-muted"}`}>
                      {m.ply % 2 === 0 && (
                        <span className="text-muted-foreground">{m.ply / 2 + 1}. </span>
                      )}
                      {m.san}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline"
                          disabled={curIdx <= -1}
                          onClick={() => setIdx(Math.max(-1, curIdx - 1))}>
                    <ChevronLeft className="size-3.5" /> {t("prev")}
                  </Button>
                  <Button size="sm" variant="outline"
                          disabled={curIdx >= tl.moves.length - 1}
                          onClick={() => setIdx(Math.min(tl.moves.length - 1, curIdx + 1))}>
                    {t("next")} <ChevronRight className="size-3.5" />
                  </Button>
                  <Button size="sm" variant="outline"
                          onClick={() => window.open(
                            `https://lichess.org/analysis/standard/${fen.replace(/ /g, "_")}`,
                            "_blank", "noopener")}>
                    <ExternalLink className="size-3.5" /> {t("Analyze on Lichess")}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  {tl.key === "book"
                    ? t("Book line from lichess openings — step through it with the buttons or click a move.")
                    : t("your game up to the mistake")}
                </p>
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t("This opening has no book line — use your game below.")}
            </p>
          )}
        </CardContent>
      </Card>

      {rep && rep.before_fen && (
        <Card>
          <CardHeader className="py-3">
            <CardTitle className="text-base">{t("your repeated mistake")}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4 md:flex-row">
            <button type="button" onClick={() => setPeek(rep)}
                    title={t("click the board for the full position")}
                    className="mx-auto w-48 shrink-0 rounded-lg md:mx-0">
              <RepeatThumb repeat={rep} />
            </button>
            <div className="flex min-w-0 flex-1 flex-col gap-2 text-sm">
              <div>
                {t("move {n}: you played {san} {count}×, engine prefers {best}", {
                  n: Math.floor(rep.ply / 2) + 1,
                  san: rep.san,
                  count: rep.count,
                  best: rep.best_san ?? "—",
                })}
              </div>
              <div className="text-xs text-muted-foreground tabular-nums">
                {t("about {pct}% win chance lost on average", {
                  pct: Math.round(100 * rep.avg_wc_loss),
                })}
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                <Button size="sm" variant="outline" onClick={() => setPeek(rep)}>
                  {t("position & engine line")}
                </Button>
                {rep.example_game_id != null && (
                  <Button size="sm" variant="outline"
                          onClick={() => onOpen(rep.example_game_id!, rep.ply)}>
                    {t("Open game")} #{rep.example_game_no ?? rep.example_game_id}
                  </Button>
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center gap-2 py-3">
          <CardTitle className="flex-1 text-base">{t("explanation")}</CardTitle>
          {d.doc.explanation_md && (
            <Button size="sm" variant="outline" disabled={explaining}
                    onClick={() => runExplain(true)}>
              {explaining ? "…" : <><RefreshCw />{t("redo")}</>}
            </Button>
          )}
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {explaining && !d.doc.explanation_md && (
            <p className="text-sm text-muted-foreground animate-pulse">
              {t("the coach is writing the explanation…")}
            </p>
          )}
          {d.doc.explanation_md ? (
            <>
              <Md md={d.doc.explanation_md} />
              {d.doc.explanation_model && (
                <p className="text-[11px] text-muted-foreground">
                  {d.doc.explanation_model}
                  {d.doc.explanation_utc ? ` · ${formatDate(d.doc.explanation_utc)}` : ""}
                </p>
              )}
            </>
          ) : !explaining ? (
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-sm text-muted-foreground">
                {t("Explain this opening to understand its ideas and your mistake in plain words.")}
              </p>
              <Button size="sm" disabled={explaining} onClick={() => runExplain(false)}>
                <Sparkles className="size-3.5" /> {t("Explain this opening")}
              </Button>
            </div>
          ) : null}
          {explErr && <p className="text-sm text-destructive">{explErr}</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="py-3">
          <CardTitle className="text-base">{t("your documentation")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <p className="text-xs text-muted-foreground">
            {t("Write what you learn about this opening — it stays in your library with the line and the explanation.")}
          </p>
          <textarea
            value={note}
            onChange={(e) => { setNote(e.target.value); setNoteDirty(true); }}
            rows={5}
            placeholder={t("write your notes here…")}
            className="w-full resize-y rounded-md border bg-background px-3 py-2 text-sm"
          />
          <div className="flex items-center gap-3">
            <Button size="sm" disabled={!noteDirty || saving} onClick={saveNote}>
              {saving ? "…" : t("save")}
            </Button>
            {(savedAt ?? d.doc.note_updated_utc) != null && !noteDirty && (
              <span className="text-xs text-muted-foreground">
                {t("saved")} {formatDate((savedAt ?? d.doc.note_updated_utc) as number)}
              </span>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="py-3">
          <CardTitle className="text-base">{t("your games in this line")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col">
          {d.games_list.map((g) => (
            <button key={g.game_id} type="button" onClick={() => onOpen(g.game_id)}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted/60">
              <span className="w-20 shrink-0 text-xs tabular-nums text-muted-foreground">
                {g.start_utc ? formatDate(g.start_utc) : "—"}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {g.opponent ?? "—"}
                {g.opponent_rating != null && (
                  <span className="ml-1 text-xs text-muted-foreground tabular-nums">
                    {g.opponent_rating}
                  </span>
                )}
              </span>
              <span className="text-xs text-muted-foreground">{t(g.my_color)}</span>
              <span className="w-14 shrink-0 text-right text-xs font-semibold"
                    style={{
                      color: g.result_pov === "win" ? "var(--success)"
                        : g.result_pov === "loss" ? "var(--error)" : undefined,
                    }}>
                {g.result_pov ? t(g.result_pov) : "—"}
              </span>
            </button>
          ))}
        </CardContent>
      </Card>

      {peek && (
        <OpeningRepeatPeek
          repeat={peek}
          onClose={() => setPeek(null)}
          onOpenGame={peek.example_game_id != null
            ? () => { const id = peek.example_game_id!; const p = peek.ply; setPeek(null); onOpen(id, p); }
            : undefined} />
      )}
    </div>
  );
}
