import { useMemo } from "react";
import {
  LABEL_ORDER, LABELS, type Analysis, type Label,
} from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LabelChip, LabelIcon } from "@/components/viewer/bits";
import { Def, How } from "@/components/How";
import { registerFr, useT } from "@/lib/i18n";

// panel-local FR entries
registerFr({
  "lichess-formula accuracy — the lila formula recomputed locally from our engine evaluations, not a number published by lichess":
    "précision formule lichess — la formule lila recalculée localement sur nos évaluations moteur, pas un chiffre publié par lichess",
  "lichess formula": "formule lichess",
  "accuracy reported by the source site": "précision publiée par le site d’origine",
  "jump to {side}'s first {label}": "aller au premier « {label} » des {side}",
  white: "blancs", black: "noirs",
  // same values as MomentCard's registrations (registerFr is last-wins, so
  // duplicates must agree); lowercased at the call site when needed
  Inaccuracy: "Imprécision", Dubious: "Douteux", Good: "Bon",
  Excellent: "Excellent", Best: "Meilleur", Brilliant: "Magnifique",
  Mistake: "Erreur", Blunder: "Gaffe",
  // how-to-read: accuracy
  "the big number": "le grand chiffre",
  "chess.com-style accuracy. Stockfish compares each of your moves to its best; a move is charged in expected-score points by how much win chance it threw away, the charge is capped at 1.5 points so one blunder can't sink an otherwise good game, and the average decides the score. It grades your decisions, not your calculation depth.":
    "une précision à la chess.com. Stockfish compare chacun de vos coups à son meilleur ; un coup est pénalisé en points de score attendu selon la part de chances de victoire qu’il a gaspillée, la pénalité est plafonnée à 1,5 point pour qu’une seule gaffe ne coule pas une bonne partie, et la moyenne donne le score. Note vos décisions, pas la profondeur de votre calcul.",
  site: "site",
  "the accuracy chess.com published for this game, from their engine run. Shown to cross-check our number: a big gap usually means their engine saw a different best move somewhere.":
    "la précision publiée par chess.com pour cette partie, issue de leur exécution du moteur. Affichée pour recouper notre chiffre : un grand écart signifie souvent que leur moteur a vu un autre meilleur coup quelque part.",
  "the same game scored with lichess' exact formula on our own engine's evaluations — not a number published by lichess (its API exposes none), just that formula applied to our Stockfish evals; use this to line the game up against games you analyse on lichess.":
    "la même partie notée avec la formule exacte de lichess sur les évaluations de notre propre moteur — pas un chiffre publié par lichess (son API n’en expose aucun), juste cette formule appliquée à nos évaluations Stockfish ; pour comparer cette partie à celles que vous analysez sur lichess.",
  // move-quality card
  "Move quality": "Qualité des coups",
  "no labelled moves": "aucun coup étiqueté",
  "{w} for White · {b} for Black": "{w} pour les Blancs · {b} pour les Noirs",
  "first number = White's count · second = Black's":
    "premier chiffre = nombre pour les Blancs · second = pour les Noirs",
  "what the labels mean": "ce que signifient les étiquettes",
  "each move is scored by the expected-score points it gave up versus Stockfish's best: ≤0.02 excellent · ≤0.05 good · ≤0.10 inaccuracy · ≤0.20 mistake · anything worse blunder. If you played the engine's move you get best — or brilliant when it is a sacrifice that stays winning and only shows up at deep search.":
    "chaque coup est noté selon les points de score attendu abandonnés par rapport au meilleur coup de Stockfish : ≤0,02 excellent · ≤0,05 bon · ≤0,10 imprécision · ≤0,20 erreur · au-delà gaffe. Si vous avez joué le coup du moteur vous obtenez meilleur — ou magnifique s’il s’agit d’un sacrifice qui reste gagnant et n’apparaît qu’en recherche profonde.",
  "counts per side": "comptes par camp",
  "the bar shows who owns those moves: solid = White, faded = Black, each sized by its count. Click a number to mark that side's first move of the class on the eval chart above. These are the same badges you see on the board and in the charts everywhere in the app.":
    "la barre montre à qui appartiennent ces coups : plein = Blancs, délavé = Noirs, chacun proportionnel à son compte. Cliquez sur un chiffre pour marquer sur le graphique ci-dessus le premier coup de cette catégorie pour ce camp. Ce sont les mêmes badges que sur l’échiquier et dans tous les graphiques de l’application.",
  // by-phase card
  "By phase": "Par phase",
  opening: "ouverture", middlegame: "milieu de partie", endgame: "finale",
  grade: "note",
  "the badge you earned most often in that phase — a summary, not your worst move.":
    "le badge obtenu le plus souvent dans cette phase — un résumé, pas votre pire coup.",
  "−x%": "−x %",
  "average win-chance given up per move in that phase; smaller is better.":
    "moyenne des chances de victoire abandonnées par coup dans cette phase ; plus petit vaut mieux.",
  phases: "les phases",
  "counted by material, not move number: opening while 28+ pieces are on the board, middlegame down to 16, endgame below that.":
    "comptées par matériel, pas par numéro de coup : ouverture tant qu’il reste 28+ pièces sur l’échiquier, milieu de partie jusqu’à 16, finale en dessous.",
});

function AccuracyCard({ a, color }: {
  a: Analysis; color: "white" | "black";
}) {
  const t = useT();
  const p = a.players[color];
  const acc = a.accuracy?.[color];
  const lacc = a.lichess_accuracy?.[color];
  const siteAcc = a.site_accuracy?.[color];
  return (
    <Card>
      <CardContent className="pt-4 flex items-baseline gap-3">
        <div>
          <div className="text-xs uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
            <span className={`inline-block size-3 rounded-sm ring-1 ring-black/20 ${color === "white" ? "bg-white" : "bg-zinc-900"}`} />
            {p?.name ?? t(color)} {p?.rating ? `(${p.rating})` : ""}
          </div>
          <div className="text-3xl font-bold tabular-nums">{acc != null ? acc.toFixed(0) : "—"}<span className="text-base font-medium text-muted-foreground">%</span></div>
          {lacc != null && <div className="text-xs text-muted-foreground" title={t("lichess-formula accuracy — the lila formula recomputed locally from our engine evaluations, not a number published by lichess")}>{t("lichess formula")}: {lacc.toFixed(1)}%</div>}
          {siteAcc != null && <div className="text-xs text-muted-foreground" title={t("accuracy reported by the source site")}>{t("site")}: {siteAcc.toFixed(1)}%</div>}
        </div>
      </CardContent>
    </Card>
  );
}

/** Move-quality stats: accuracy, badge counts, per-phase grades.
 * Count numbers jump to the first move of that class on the eval chart. */
export function StatsCard({ a, onJump }: {
  a: Analysis; onJump: (ply: number) => void;
}) {
  const t = useT();
  const labels = LABEL_ORDER.filter((l) => (a.label_counts.white[l] ?? 0) + (a.label_counts.black[l] ?? 0) > 0);
  if (a.label_counts.white.dubious || a.label_counts.black.dubious) labels.push("dubious");
  const phases = ["opening", "middlegame", "endgame"] as const;

  // first move of each (label, side) pair: the jump target for each count
  const firstOf = useMemo(() => {
    const m = new Map<string, number>();
    for (const mv of a.moves) {
      const k = `${mv.label}:${mv.ply % 2 === 0 ? "white" : "black"}`;
      if (!m.has(k)) m.set(k, mv.ply);
    }
    return m;
  }, [a]);

  const count = (l: Label, side: "white" | "black", n: number) => {
    const ply = firstOf.get(`${l}:${side}`);
    if (!n || ply == null) return <span className="w-7 px-1 text-center text-muted-foreground">0</span>;
    return (
      <button onClick={() => onJump(ply)}
              className="min-h-7 w-7 rounded px-1 text-center font-semibold tabular-nums hover:bg-muted"
              style={{ color: LABELS[l].bg }}
              title={t("jump to {side}'s first {label}", { side: t(side), label: t(LABELS[l].name).toLowerCase() })}>
        {n}
      </button>
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3">
        <AccuracyCard a={a} color="white" />
        <AccuracyCard a={a} color="black" />
      </div>
      <How storeKey="chessstats.how.acc">
        <Def term="the big number">{t("chess.com-style accuracy. Stockfish compares each of your moves to its best; a move is charged in expected-score points by how much win chance it threw away, the charge is capped at 1.5 points so one blunder can't sink an otherwise good game, and the average decides the score. It grades your decisions, not your calculation depth.")}</Def>
        <Def term={t("lichess formula")}>{t("the same game scored with lichess' exact formula on our own engine's evaluations — not a number published by lichess (its API exposes none), just that formula applied to our Stockfish evals; use this to line the game up against games you analyse on lichess.")}</Def>
        <Def term="site">{t("the accuracy chess.com published for this game, from their engine run. Shown to cross-check our number: a big gap usually means their engine saw a different best move somewhere.")}</Def>
      </How>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">{t("Move quality")}</CardTitle></CardHeader>
        <CardContent className="space-y-1.5">
          {labels.length === 0 && <div className="text-xs text-muted-foreground">{t("no labelled moves")}</div>}
          {labels.map((l) => {
            const w = a.label_counts.white[l] ?? 0, b = a.label_counts.black[l] ?? 0;
            return (
              <div key={l} className="grid grid-cols-[1.15rem_5.6rem_1fr_auto] items-center gap-2 text-sm">
                <LabelIcon label={l} />
                <span className="text-muted-foreground">{t(LABELS[l].name)}</span>
                <span className="flex h-1.5 overflow-hidden rounded-full ring-1 ring-border/50"
                      title={t("{w} for White · {b} for Black", { w, b })}>
                  <span style={{ flex: w, background: LABELS[l].bg }} />
                  <span style={{ flex: b, background: LABELS[l].bg, opacity: 0.45 }} />
                </span>
                <span className="flex items-center gap-1 text-xs">
                  {count(l, "white", w)}<span className="text-muted-foreground">·</span>{count(l, "black", b)}
                </span>
              </div>
            );
          })}
          <div className="grid grid-cols-[1.15rem_5.6rem_1fr_auto] gap-2 pt-1 text-[11px] text-muted-foreground border-t">
            <span />
            <span className="flex items-center gap-1 min-w-0" title={a.players.white?.name ?? t("white")}><span className="inline-block size-2.5 rounded-sm ring-1 ring-black/20 bg-white shrink-0" /><span className="truncate">{a.players.white?.name ?? t("white")}</span></span>
            <span className="flex items-center gap-1 min-w-0" title={a.players.black?.name ?? t("black")}><span className="inline-block size-2.5 rounded-sm ring-1 ring-black/20 bg-zinc-900 shrink-0" /><span className="truncate">{a.players.black?.name ?? t("black")}</span></span>
            <span className="flex items-center gap-1" title={t("first number = White's count · second = Black's")}>
              <span className="w-7 flex items-center justify-center"><span className="inline-block size-2.5 rounded-sm ring-1 ring-black/20 bg-white" /></span>
              <span>·</span>
              <span className="w-7 flex items-center justify-center"><span className="inline-block size-2.5 rounded-sm ring-1 ring-black/20 bg-zinc-900" /></span>
            </span>
          </div>
          <div className="pt-1">
            <How storeKey="chessstats.how.labels">
              <Def term="what the labels mean">{t("each move is scored by the expected-score points it gave up versus Stockfish's best: ≤0.02 excellent · ≤0.05 good · ≤0.10 inaccuracy · ≤0.20 mistake · anything worse blunder. If you played the engine's move you get best — or brilliant when it is a sacrifice that stays winning and only shows up at deep search.")}</Def>
              <Def term="counts per side">{t("the bar shows who owns those moves: solid = White, faded = Black, each sized by its count. Click a number to mark that side's first move of the class on the eval chart above. These are the same badges you see on the board and in the charts everywhere in the app.")}</Def>
            </How>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">{t("By phase")}</CardTitle></CardHeader>
        <CardContent className="space-y-1.5">
          {phases.map((ph) => {
            const wp = a.phases.white[ph], bp = a.phases.black[ph];
            if (!wp && !bp) return null;
            return (
              <div key={ph} className="grid grid-cols-[5.5rem_1fr_1fr] items-center gap-2 text-sm">
                <span className="text-muted-foreground capitalize">{t(ph)}</span>
                <span className="flex items-center gap-1.5 min-w-0">
                  {wp ? <><LabelChip label={wp.grade} glyph={false} /> <em className="text-xs text-muted-foreground not-italic tabular-nums">−{(wp.avg_wc_loss * 100).toFixed(1)}%</em></> : <span className="text-xs text-muted-foreground">—</span>}
                </span>
                <span className="flex items-center gap-1.5 min-w-0">
                  {bp ? <><LabelChip label={bp.grade} glyph={false} /> <em className="text-xs text-muted-foreground not-italic tabular-nums">−{(bp.avg_wc_loss * 100).toFixed(1)}%</em></> : <span className="text-xs text-muted-foreground">—</span>}
                </span>
              </div>
            );
          })}
          <div className="grid grid-cols-[5.5rem_1fr_1fr] gap-2 pt-1 text-[11px] text-muted-foreground border-t">
            <span /><span>{a.players.white?.name ?? t("white")}</span><span>{a.players.black?.name ?? t("black")}</span>
          </div>
          <div className="pt-1">
            <How storeKey="chessstats.how.phase">
              <Def term="grade">{t("the badge you earned most often in that phase — a summary, not your worst move.")}</Def>
              <Def term="−x%">{t("average win-chance given up per move in that phase; smaller is better.")}</Def>
              <Def term="phases">{t("counted by material, not move number: opening while 28+ pieces are on the board, middlegame down to 16, endgame below that.")}</Def>
            </How>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
