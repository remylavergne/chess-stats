import { useEffect, useState } from "react";
import { api, type Journey } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Swords, Plus, ChessRook, ChessQueen, type LucideIcon } from "lucide-react";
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
  "your moves": "tes coups",
  "≈ {n} per game · across {g} games": "≈ {n} par partie · sur {g} parties",
  "pieces captured": "pièces capturées",
  checks: "échecs", castles: "roques", promotions: "promotions",
  "1 every {n} moves": "tous les {n} coups",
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

function FlavorTile({ chartVar, Icon, count, total, label }: {
  chartVar: string; Icon: LucideIcon; count: number; total: number; label: string;
}) {
  const t = useT();
  const every = count > 0 ? total / count : 0;
  const rate = every >= 10 ? String(Math.round(every))
                           : String(Math.round(every * 10) / 10);
  const pct = total > 0 ? Math.max((count / total) * 100, 2.5) : 0;
  return (
    <div className="flex flex-col gap-1.5 rounded-xl bg-card p-4 text-card-foreground ring-1 ring-foreground/10 shadow-clay">
      <div className="flex items-center gap-2">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full"
              style={{ background: `color-mix(in oklab, var(${chartVar}) 15%, transparent)`,
                       color: `var(${chartVar})` }}>
          <Icon className="size-4" strokeWidth={2.25} />
        </span>
        <span className="text-2xl font-bold tracking-tight">{count.toLocaleString()}</span>
      </div>
      <span className="text-xs text-muted-foreground">{t(label)}</span>
      <span className="w-fit rounded-full px-2 py-0.5 text-[10px] font-medium"
            style={{ background: `color-mix(in oklab, var(${chartVar}) 12%, transparent)`,
                     color: `var(${chartVar})` }}>
        {t("1 every {n} moves", { n: rate })}
      </span>
      <div className="mt-auto h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full"
             style={{ width: `${pct}%`, background: `var(${chartVar})` }} />
      </div>
    </div>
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

      {/* by the numbers — bento grid */}
      <div className="flex flex-col gap-2">
        <span className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
          {t("by the numbers")}
        </span>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {/* hero: total moves you played */}
          <div className="relative col-span-2 flex flex-col justify-center gap-1 overflow-hidden rounded-xl bg-primary p-6 text-primary-foreground shadow-clay lg:row-span-2">
            <span aria-hidden className="pointer-events-none absolute -right-3 -bottom-8 text-[9rem] leading-none opacity-10">
              ♞
            </span>
            <span className="text-xs font-semibold uppercase tracking-widest opacity-75">
              {t("your moves")}
            </span>
            <span className="text-5xl font-bold tracking-tight">
              {j.flavor.moves.toLocaleString()}
            </span>
            <span className="text-xs opacity-80">
              {t("≈ {n} per game · across {g} games", {
                n: Math.round(j.flavor.moves / Math.max(j.time.games_timed, 1)),
                g: j.time.games_timed,
              })}
            </span>
          </div>
          <FlavorTile chartVar="--chart-1" Icon={Swords} count={j.flavor.captures}
                      total={j.flavor.moves} label="pieces captured" />
          <FlavorTile chartVar="--chart-2" Icon={Plus} count={j.flavor.checks}
                      total={j.flavor.moves} label="checks" />
          <FlavorTile chartVar="--chart-3" Icon={ChessRook} count={j.flavor.castles}
                      total={j.flavor.moves} label="castles" />
          <FlavorTile chartVar="--chart-4" Icon={ChessQueen} count={j.flavor.promotions}
                      total={j.flavor.moves} label="promotions" />
        </div>
      </div>
    </div>
  );
}