import { useEffect, useState, type MouseEvent } from "react";
import { api, type FairPlayFlagged, type RepeatOffender } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatTile } from "@/components/StatTile";
import { FairPlayDot, SIGNAL_NAME } from "@/components/viewer/FairPlayDot";
import { SubjectCheckPanel } from "@/components/viewer/SubjectCheckPanel";
import { SiteIcon } from "@/components/SiteIcon";
import { registerFr, useLocale, useT } from "@/lib/i18n";
import { formatDate } from "@/lib/date";
import { Shield, ShieldCheck, Eye, AlertTriangle, ShieldAlert, HelpCircle, Loader2 } from "lucide-react";
import { isCheckReady, isCheckRunning, useSubjectCheck,
         type ActiveSubjectCheck } from "@/lib/subjectCheck";

// Page-local FR entries. Signal NAMES are registered by FairPlayDot (shared
// source); this page adds the plain-language glossary + section copy. The ask
// was explanations a non-expert can follow — no jargon, honest about limits.
registerFr({
  "fair-play": "fair-play",
  "Fair-play — why an opponent gets flagged":
    "Fair-play — pourquoi un adversaire est signalé",
  "These are heuristics, not proof: every signal is computed from the engine analysis of your games compared against a reference pool (your library + a Lichess sample), and a player is only flagged when several combine. The goal is to point at opponents worth a second look — never to accuse. One odd signal on its own means nothing.":
    "Ce sont des heuristiques, pas des preuves : chaque signal est calculé à partir de l’analyse moteur de tes parties comparées à un pool de référence (ta bibliothèque + un échantillon Lichess), et un joueur n’est signalé que lorsque plusieurs se combinent. Le but est de pointer les adversaires à regarder de plus près — jamais d’accuser. Un signal isolé ne veut rien dire.",
  "Reference pool — {games} analyzed games, {ref} from the Lichess sample":
    "Pool de référence — {games} parties analysées, {ref} issues de l’échantillon Lichess",
  "Player sides per 200-Elo band (Lichess reference share in parentheses).":
    "Côtés joueurs par bande de 200 Elo (part de la référence Lichess entre parenthèses).",
  "The reference pool is your analyzed games plus a Lichess open-database sample: 200 real-time games per 200-Elo band from 400 up (bullet and daily excluded).":
    "Le pool de référence est tes parties analysées plus un échantillon de la base ouverte Lichess : 200 parties temps réel par bande de 200 Elo dès 400 (bullet et daily exclus).",
  "game(s) analyzed": "partie(s) analysée(s)",
  "no flags": "sans alerte",
  "worth a second look": "à regarder",
  "suspicious": "suspect",
  "highly suspicious": "très suspect",
  "not enough data": "données insuffisantes",
  "Understanding the signals": "Comprendre les signaux",
  "Flagged games — {n} game(s)": "Parties signalées — {n} partie(s)",
  "Repeat suspects — flagged in 2 or more games":
    "Suspects récidivistes — signalés dans 2 parties ou plus",
  "flagged in {flagged} of {games}": "signalé dans {flagged} sur {games}",
  "no flagged games — the fair-play pass is clean for now":
    "aucune partie signalée — le fair-play est propre pour l’instant",
  "{count} suspicious or worse opponent(s)":
    "{count} adversaire(s) suspect(s) ou pire",
  "Your own side — same fair-play scale":
    "Votre côté — même échelle fair-play",
  "The same signals and thresholds applied to your side of each analyzed game — a false-positive check: honest play should mostly land in clear.":
    "Les mêmes signaux et seuils appliqués à votre côté de chaque partie analysée — un contrôle des faux positifs : un jeu honnête doit surtout finir sans alerte.",
  "your side — analyzed": "votre côté — analysées",
  "your side — no flags": "votre côté — sans alerte",
  "your side — worth a look": "votre côté — à regarder",
  "your side — suspicious": "votre côté — suspect",
  "your side — highly suspicious": "votre côté — très suspect",
  "your side — insufficient data": "votre côté — données insuffisantes",
  // glossary — plain-language descriptions (English keys → FR)
  "How precisely you play in complex middlegame positions, compared with players of a similar rating. Sitting far above your rating band can mean help.":
    "La précision de jeu en milieu de partie sur des positions complexes, comparée aux joueurs d’un rating similaire. Être très au-dessus de sa bande de rating peut signifier une aide.",
  "The share of moves that are the engine’s absolute best. Humans rarely sustain this level move after move.":
    "La part de coups qui sont le meilleur coup absolu du moteur. Les humains y parviennent rarement coup après coup.",
  "Share of moves that are Maia-3's single most likely move for a player of that rating (a human-move model). A cheater following a move-at-your-rating arrow matches it almost every time; a human matches roughly 2 in 5.":
    "Part des coups qui sont le coup le plus probable de Maia-3 pour un joueur de ce rating (un modèle de coups humains). Un tricheur qui suit une flèche « coup de son niveau » le suit presque à chaque fois ; un humain le retrouve environ 2 fois sur 5.",
  "Time spent per move is unnaturally regular — like a machine. Humans vary their thinking.":
    "Le temps passé par coup est anormalement régulier — comme une machine. Les humains varient leur réflexion.",
  "A run of engine-best moves played in very short time — hard for a human to produce.":
    "Une série de coups parfaits joués en très peu de temps — difficile pour un humain.",
  "Thinking time does not grow with how hard the position is. A human slows down in complex positions; a bot’s delay ignores difficulty.":
    "Le temps de réflexion n’augmente pas avec la difficulté de la position. Un humain ralentit sur les positions complexes ; le délai d’un bot ignore la difficulté.",
  "Imperfect moves that still sit inside the engine’s top candidate lines (MultiPV). Human errors usually leave the engine’s lines.":
    "Des coups imparfaits qui restent dans les meilleures lignes du moteur (MultiPV). Les erreurs humaines sortent généralement des lignes moteur.",
  "Playing far above what the rating should produce — a 400 moving like a 2000. The rating and the quality of play don’t match.":
    "Jouer bien au-dessus de ce que le rating devrait produire — un 400 qui joue comme un 2000. Le rating et la qualité du jeu ne correspondent pas.",
});

// glossary order matches the signal keys the scorer emits.
const GLOSSARY: { key: string; desc: string }[] = [
  { key: "midgame_accuracy",
    desc: "How precisely you play in complex middlegame positions, compared with players of a similar rating. Sitting far above your rating band can mean help." },
  { key: "perfect_rate",
    desc: "The share of moves that are the engine’s absolute best. Humans rarely sustain this level move after move." },
  { key: "maia_agreement",
    desc: "Share of moves that are Maia-3's single most likely move for a player of that rating (a human-move model). A cheater following a move-at-your-rating arrow matches it almost every time; a human matches roughly 2 in 5." },
  { key: "flat_clock",
    desc: "Time spent per move is unnaturally regular — like a machine. Humans vary their thinking." },
  { key: "fast_perfect_burst",
    desc: "A run of engine-best moves played in very short time — hard for a human to produce." },
  { key: "timing_vs_difficulty",
    desc: "Thinking time does not grow with how hard the position is. A human slows down in complex positions; a bot’s delay ignores difficulty." },
  { key: "engine_line_deviation",
    desc: "Imperfect moves that still sit inside the engine’s top candidate lines (MultiPV). Human errors usually leave the engine’s lines." },
  { key: "rating_plausibility",
    desc: "Playing far above what the rating should produce — a 400 moving like a 2000. The rating and the quality of play don’t match." },
];

function signalName(t: (k: string) => string, key: string): string {
  return key in SIGNAL_NAME ? t(SIGNAL_NAME[key]) : key;
}

/** Shield button beside a flagged opponent: shield → spinner while a check
 * runs, → shield + green dot when a background check finished and its
 * report was not opened yet. */
function SubjectCheckButton({ active, source, username, onClick }: {
  active: ActiveSubjectCheck | null;
  source: string; username: string;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
}) {
  const t = useT();
  const running = isCheckRunning(active, source, username);
  const ready = isCheckReady(active, source, username);
  const label = running
    ? "Check in progress…"
    : ready ? "Report ready — click to view" : "Check this player";
  return (
    <button className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={onClick} aria-label={t(label)} title={t(label)}>
      {running
        ? <Loader2 className="size-3.5 animate-spin" />
        : <span className="relative inline-flex">
            <ShieldCheck className="size-3.5" />
            {ready && (
              <span className="absolute -right-1 -top-1 size-1.5 rounded-full bg-[var(--success)]" />
            )}
          </span>}
    </button>
  );
}

/** Dedicated fair-play tab: a plain-language glossary of the suspicion
 * signals, the games flagged watch-or-worse (with the signals that fired),
 * and the repeat suspects. Everything here is derived from the same engine
 * analysis the per-game dot uses — this page just makes it legible. */
export function FairPlayPage({ user, onOpen }:
  { user: string; onOpen: (id: number) => void }) {
  const t = useT();
  const locale = useLocale();
  const [flagged, setFlagged] = useState<FairPlayFlagged | null>(null);
  const [offenders, setOffenders] = useState<RepeatOffender[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [subject, setSubject] = useState<{ source: string; username: string; rating: number | null } | null>(null);
  // the in-flight subject check (keeps running when the dialog closes): its
  // shield shows a spinner so the background work stays visible
  const activeCheck = useSubjectCheck();

  useEffect(() => {
    if (!user) return;
    api.fairplayFlagged(user)
      .then(setFlagged)
      .catch((e) => setErr(String(e instanceof Error ? e.message : e)));
    api.repeatOffenders(user)
      .then((r) => setOffenders(r.offenders))
      .catch(() => {});
  }, [user]);

  const counts = flagged?.counts;
  const total = counts
    ? Object.values(counts).reduce((a, b) => a + b, 0) : 0;
  const selfCounts = flagged?.self_counts;
  const selfTotal = selfCounts
    ? Object.values(selfCounts).reduce((a, b) => a + b, 0) : 0;

  return (
    <div className="max-w-6xl mx-auto px-4 py-6 flex flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold">
          {t("Fair-play — why an opponent gets flagged")}
        </h1>
        <p className="text-sm text-muted-foreground">
          {t("These are heuristics, not proof: every signal is computed from the engine analysis of your games compared against a reference pool (your library + a Lichess sample), and a player is only flagged when several combine. The goal is to point at opponents worth a second look — never to accuse. One odd signal on its own means nothing.")}
        </p>
      </div>

      {err && <p className="text-sm text-destructive">{err}</p>}

      {counts && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <StatTile label={t("game(s) analyzed")} value={total.toLocaleString(locale)}
                     Icon={Shield} color="var(--primary)" />
          <StatTile label={t("no flags")} value={counts.clear.toLocaleString(locale)}
                     Icon={ShieldCheck} color="var(--success)" />
          <StatTile label={t("worth a second look")} value={counts.watch.toLocaleString(locale)}
                     Icon={Eye} color="var(--warning)" />
          <StatTile label={t("suspicious")} value={counts.suspicious.toLocaleString(locale)}
                     Icon={AlertTriangle} color="var(--error)" />
          <StatTile label={t("highly suspicious")} value={counts.highly_suspicious.toLocaleString(locale)}
                     Icon={ShieldAlert} color="var(--error)" />
          <StatTile label={t("not enough data")} value={counts.unknown.toLocaleString(locale)}
                     Icon={HelpCircle} color="var(--muted-foreground)" />
        </div>
      )}

      {selfCounts && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">
              {t("Your own side — same fair-play scale")}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <p className="text-xs text-muted-foreground">
              {t("The same signals and thresholds applied to your side of each analyzed game — a false-positive check: honest play should mostly land in clear.")}
            </p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
              <StatTile size="sm" label={t("your side — analyzed")}
                        value={selfTotal.toLocaleString(locale)}
                        Icon={Shield} color="var(--primary)" />
              <StatTile size="sm" label={t("your side — no flags")}
                        value={selfCounts.clear.toLocaleString(locale)}
                        Icon={ShieldCheck} color="var(--success)" />
              <StatTile size="sm" label={t("your side — worth a look")}
                        value={selfCounts.watch.toLocaleString(locale)}
                        Icon={Eye} color="var(--warning)" />
              <StatTile size="sm" label={t("your side — suspicious")}
                        value={selfCounts.suspicious.toLocaleString(locale)}
                        Icon={AlertTriangle} color="var(--error)" />
              <StatTile size="sm" label={t("your side — highly suspicious")}
                        value={selfCounts.highly_suspicious.toLocaleString(locale)}
                        Icon={ShieldAlert} color="var(--error)" />
              <StatTile size="sm" label={t("your side — insufficient data")}
                        value={selfCounts.unknown.toLocaleString(locale)}
                        Icon={HelpCircle} color="var(--muted-foreground)" />
            </div>
          </CardContent>
        </Card>
      )}

      <details className="rounded-lg border border-foreground/10 bg-muted/40 px-3 py-2">
        <summary className="cursor-pointer text-sm font-medium">
          {t("Understanding the signals")}
        </summary>
        <ul className="mt-2 flex flex-col gap-2">
          {GLOSSARY.map((g) => (
            <li key={g.key} className="text-sm">
              <span className="font-medium">{signalName(t, g.key)}</span>
              {" — "}
              <span className="text-muted-foreground">{t(g.desc)}</span>
            </li>
          ))}
        </ul>
      </details>

      {flagged?.reference && flagged.reference.games > 0 && (
        <details className="rounded-lg border border-foreground/10 bg-muted/40 px-3 py-2">
          <summary className="cursor-pointer text-sm font-medium">
            {t("Reference pool — {games} analyzed games, {ref} from the Lichess sample",
               { games: flagged.reference.games.toLocaleString(locale),
                 ref: flagged.reference.reference_games.toLocaleString(locale) })}
          </summary>
          <p className="mt-2 text-xs text-muted-foreground">
            {t("The reference pool is your analyzed games plus a Lichess open-database sample: 200 real-time games per 200-Elo band from 400 up (bullet and daily excluded).")}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("Player sides per 200-Elo band (Lichess reference share in parentheses).")}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {flagged.reference.bands.filter((b) => b.slots > 0).map((b) => (
              <span key={b.lo}
                    className="rounded bg-muted px-1.5 py-0.5 text-[10px] tabular-nums">
                {b.lo}{b.hi == null ? "+" : `–${b.hi - 1}`} · {b.slots.toLocaleString(locale)}
                {b.reference_slots > 0 && ` (+${b.reference_slots.toLocaleString(locale)})`}
              </span>
            ))}
          </div>
        </details>
      )}

      {flagged && flagged.flagged.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {t("no flagged games — the fair-play pass is clean for now")}
        </p>
      )}

      {flagged && flagged.flagged.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">
              {t("Flagged games — {n} game(s)", { n: flagged.flagged.length })}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {flagged.flagged.map((g) => (
              <div key={g.game_id}
                   className="flex items-center gap-2 text-sm flex-wrap">
                <button className="underline underline-offset-2 text-left"
                        onClick={() => onOpen(g.game_id)}>
                  {g.date
                    ? formatDate(g.date)
                    : `#${g.my_game_no ?? g.game_id}`}
                </button>
                <SiteIcon site={g.source} />
                <span className="font-mono text-xs">{g.opponent ?? "—"}</span>
                {g.rating != null && (
                  <span className="text-xs text-muted-foreground">
                    {g.rating}
                  </span>
                )}
                <FairPlayDot fp={g.dual.strict} fpLoose={g.dual.loose} />
                <SubjectCheckButton active={activeCheck} source={g.source}
                                    username={g.opponent!}
                                    onClick={() => setSubject({ source: g.source, username: g.opponent!, rating: g.rating })} />
                <span className="flex gap-1 flex-wrap">
                  {g.dual.strict.signals
                    .filter((s) => s.verdict !== "normal")
                    .map((s) => (
                      <span key={s.key}
                            className="rounded bg-muted px-1.5 py-0.5 text-[10px]">
                        {signalName(t, s.key)} · {t(s.verdict)}
                      </span>
                    ))}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {offenders.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">
              {t("Repeat suspects — flagged in 2 or more games")}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-1.5">
            {offenders.map((o) => (
              <details key={`${o.source}:${o.username}`}>
                <summary className="flex items-center gap-2 text-sm cursor-pointer">
                  <SiteIcon site={o.source} />
                  <span className="font-mono text-xs">{o.username}</span>
                  {o.rating != null && (
                    <span className="text-xs text-muted-foreground">
                      {o.rating}
                    </span>
                  )}
                  <FairPlayDot level={o.worst_level} />
                  <span className="text-xs text-muted-foreground">
                    {t("flagged in {flagged} of {games}",
                       { flagged: o.flagged, games: o.games })}
                  </span>
                  <SubjectCheckButton active={activeCheck} source={o.source}
                                      username={o.username}
                                      onClick={(e) => { e.preventDefault(); e.stopPropagation();
                                                       setSubject({ source: o.source, username: o.username, rating: o.rating }); }} />
                </summary>
                <div className="mt-1 flex gap-2 flex-wrap pl-5">
                  {o.game_ids.map((gid) => (
                    <button key={gid}
                            className="text-xs underline underline-offset-2 text-muted-foreground"
                            onClick={() => onOpen(gid)}>
                      #{gid}
                    </button>
                  ))}
                </div>
              </details>
            ))}
          </CardContent>
        </Card>
      )}

      {/* fair-play subject check overlay */}
      {subject && (
        <SubjectCheckPanel source={subject.source} username={subject.username}
                           rating={subject.rating} onOpenGame={onOpen}
                           onClose={() => setSubject(null)} />
      )}
    </div>
  );
}