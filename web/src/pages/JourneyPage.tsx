import { useEffect, useState } from "react";
import { api, type Journey } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { registerFr, useT } from "@/lib/i18n";

// page-local FR entries (shared glossary keys reused verbatim)
registerFr({
  "My journey": "Mon parcours",
  "{n} games · {a} → {b}": "{n} parties · {a} → {b}",
  "time on the board": "temps de jeu",
  "≈ {d} days": "≈ {d} jours",
  "{n} games": "{n} parties",
  "{n} games spanning days are excluded": "{n} parties étalées sur plusieurs jours sont exclues",
  wins: "victoires", losses: "défaites", draws: "nuls",
  "{p}% win rate": "{p} % de victoires",
  "+{n} no result": "+{n} sans résultat",
  "peak rating": "classement maximum",
  "best win streak": "plus belle série de victoires",
  "worst loss streak": "plus longue série de défaites",
  journey: "parcours", months: "mois", "since {date}": "depuis {date}",
  "most active": "le plus actif",
  Sunday: "dimanche", Monday: "lundi", Tuesday: "mardi", Wednesday: "mercredi",
  Thursday: "jeudi", Friday: "vendredi", Saturday: "samedi",
  "favorite openings": "ouvertures préférées",
  "by the numbers": "en chiffres",
  "In {moves} moves you captured {captures} pieces, delivered {checks} checks, castled {castles} times and promoted {promotions} pawns.":
    "En {moves} coups, tu as capturé {captures} pièces, donné {checks} échecs, roqué {castles} fois et promu {promotions} pions.",
  "loading…": "chargement…",
});

function Stat({ label, value, sub }: {
  label: string; value: string; sub?: string;
}) {
  return (
    <Card>
      <CardContent className="pt-4 pb-4 flex flex-col gap-0.5">
        <span className="text-xs uppercase tracking-wide text-muted-foreground">
          {label}
        </span>
        <span className="text-2xl font-semibold">{value}</span>
        {sub && <span className="text-xs text-muted-foreground">{sub}</span>}
      </CardContent>
    </Card>
  );
}

export function JourneyPage({ user }: { user: string }) {
  const t = useT();
  const [j, setJ] = useState<Journey | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    api.journey(user)
      .then((d) => { if (!stop) { setJ(d); setErr(null); } })
      .catch((e) => { if (!stop) setErr(String(e)); });
    return () => { stop = true; };
  }, [user]);

  if (err) {
    return (
      <div className="max-w-5xl mx-auto p-4">
        <Card><CardContent className="pt-4 text-sm text-muted-foreground">{err}</CardContent></Card>
      </div>
    );
  }
  if (!j) {
    return (
      <div className="max-w-5xl mx-auto p-4">
        <Card><CardContent className="pt-4 text-sm text-muted-foreground">{t("loading…")}</CardContent></Card>
      </div>
    );
  }

  const hours = j.time.total_ms / 3_600_000;
  const days = hours / 24;
  const monthYear: Intl.DateTimeFormatOptions = { month: "short", year: "numeric" };
  const since = j.journey.first_utc == null ? ""
    : new Date(j.journey.first_utc).toLocaleDateString(undefined, monthYear);
  const until = j.journey.last_utc == null ? ""
    : new Date(j.journey.last_utc).toLocaleDateString(undefined, monthYear);

  return (
    <div className="max-w-5xl mx-auto p-4 flex flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold">{t("My journey")}</h1>
        <p className="text-xs text-muted-foreground">
          {t("{n} games · {a} → {b}", { n: j.games, a: since, b: until })}
        </p>
      </div>

      {/* hero: total time on the board */}
      <Card>
        <CardContent className="pt-6 pb-6 flex flex-col items-center gap-1 text-center">
          <span className="text-xs uppercase tracking-wide text-muted-foreground">
            {t("time on the board")}
          </span>
          <span className="text-5xl font-bold">{hours.toFixed(1)} h</span>
          <span className="text-xs text-muted-foreground">
            {t("≈ {d} days", { d: days.toFixed(1) })} · {t("{n} games", { n: j.time.games_timed })}
          </span>
          {j.time.excluded_long > 0 && (
            <span className="text-[11px] text-muted-foreground/70">
              {t("{n} games spanning days are excluded", { n: j.time.excluded_long })}
            </span>
          )}
        </CardContent>
      </Card>

      {/* fun stats grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat label={t("wins")} value={String(j.record.wins)}
               sub={j.record.win_rate != null ? t("{p}% win rate", { p: j.record.win_rate }) : undefined} />
        <Stat label={t("losses")} value={String(j.record.losses)} />
        <Stat label={t("draws")} value={String(j.record.draws)}
               sub={t("+{n} no result", { n: j.record.unknown })} />
        <Stat label={t("peak rating")}
               value={j.peak_rating != null ? String(j.peak_rating) : "—"} />
        <Stat label={t("best win streak")} value={String(j.streaks.best_win)} />
        <Stat label={t("worst loss streak")} value={String(j.streaks.worst_loss)} />
        <Stat label={t("journey")}
               value={j.journey.months != null ? `${j.journey.months} ${t("months")}` : "—"}
               sub={t("since {date}", { date: since })} />
        <Stat label={t("most active")}
               value={j.active.weekday ? t(j.active.weekday) : "—"}
               sub={j.active.hour_utc != null ? `${j.active.hour_utc}:00 UTC` : undefined} />
      </div>

      {/* favourite openings */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">{t("favorite openings")}</CardTitle>
        </CardHeader>
        <CardContent className="pt-0">
          <ol className="flex flex-col gap-1 text-sm">
            {j.openings.map((o, i) => (
              <li key={`${o.eco}${o.name}`} className="flex justify-between gap-2">
                <span><span className="text-muted-foreground">{i + 1}. </span>{o.name}</span>
                <span className="text-muted-foreground whitespace-nowrap">
                  {t("{n} games", { n: o.games })}
                </span>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

      {/* by the numbers */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">{t("by the numbers")}</CardTitle>
        </CardHeader>
        <CardContent className="pt-0 text-sm text-muted-foreground">
          {t("In {moves} moves you captured {captures} pieces, delivered {checks} checks, castled {castles} times and promoted {promotions} pawns.", {
            moves: j.flavor.moves.toLocaleString(),
            captures: j.flavor.captures.toLocaleString(),
            checks: j.flavor.checks.toLocaleString(),
            castles: j.flavor.castles.toLocaleString(),
            promotions: j.flavor.promotions.toLocaleString(),
          })}
        </CardContent>
      </Card>
    </div>
  );
}