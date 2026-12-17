import { useEffect, useState } from "react";
import { api, type CountriesSummary, type Journey } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Swords, Plus, ChessRook, ChessQueen, Clock, Trophy, ThumbsDown, Equal, Crown, Flame, TrendingDown, Footprints, Activity, type LucideIcon } from "lucide-react";
import { registerFr, useLocale, useT } from "@/lib/i18n";
import { Flag, countryName } from "@/components/Flag";

// page-local FR entries (shared glossary keys reused verbatim)
registerFr({
  "My journey": "Mon parcours",
  "{n} games · {a} → {b}": "{n} parties · {a} → {b}",
  "time on the board": "temps de jeu",
  "≈ {d} days": "≈ {d} jours",
  "{n} games": "{n} parties",
  "{n} games spanning days are excluded": "{n} parties étalées sur plusieurs jours sont exclues",
  "{n} daily games are excluded": "{n} parties en cadence daily sont exclues",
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
  "{m} months": "{m} mois",
  "{d} days": "{d} jours",
  "{m} months and {d} days": "{m} mois et {d} jours",
  "countries met — {n} countries": "pays rencontrés — {n} pays",
  "{n} games against opponents with no country on their profile":
    "{n} parties contre des adversaires sans pays sur leur profil",
});

function Stat({ label, value, sub, Icon, chartVar }: {
  label: string; value: string; sub?: string; Icon?: LucideIcon; chartVar?: string;
}) {
  return (
    <Card>
      <CardContent className="pt-4 pb-4 flex flex-col gap-1.5">
        <span className="text-xs uppercase tracking-wide text-muted-foreground">
          {label}
        </span>
        <div className="flex items-center gap-3">
          {Icon && chartVar && (
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full"
                  style={{ background: `color-mix(in oklab, var(${chartVar}) 15%, transparent)`,
                           color: `var(${chartVar})` }}>
              <Icon className="size-4" strokeWidth={2.25} />
            </span>
          )}
          <span className="min-w-0 text-2xl font-semibold leading-none tracking-tight tabular-nums">{value}</span>
        </div>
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

/** Count from 0 up to `target` (ease-out cubic, ~700 ms) for the hero
 * number. prefers-reduced-motion: the final value shows immediately. */
function useCountUp(target: number, durationMs = 700) {
  const [value, setValue] = useState(() =>
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? target : 0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setValue(target);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const p = Math.min((now - t0) / durationMs, 1);
      setValue(target * (1 - Math.pow(1 - p, 3)));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, durationMs]);
  return value;
}

/** The page's main card: total time on the board, gradient hero in the
 * clay theme's primary→accent tokens. */
function HeroTime({ hours, days, games, excluded, daily }: {
  hours: number; days: number; games: number; excluded: number; daily: number;
}) {
  const t = useT();
  const animated = useCountUp(hours);
  return (
    <div className="relative overflow-hidden rounded-xl bg-linear-to-br from-primary to-accent p-6 text-primary-foreground shadow-clay">
      <div aria-hidden
           className="pointer-events-none absolute left-1/2 top-1/2 h-44 w-80 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/10 blur-3xl" />
      <div className="relative flex flex-col items-center gap-1.5 text-center">
        <span className="flex size-8 items-center justify-center rounded-full bg-white/20">
          <Clock className="size-4" aria-hidden />
        </span>
        <span className="text-xs uppercase tracking-wide text-white/70">
          {t("time on the board")}
        </span>
        <span className="flex items-baseline font-bold tabular-nums">
          <span className="text-6xl">{animated.toFixed(1)}</span>
          <span className="ml-1 text-2xl text-white/75">h</span>
        </span>
        <span className="mt-1 flex flex-wrap items-center justify-center gap-2 text-xs">
          <span className="rounded-full bg-white/15 px-2.5 py-0.5">
            {t("≈ {d} days", { d: days.toFixed(1) })}
          </span>
          <span className="rounded-full bg-white/15 px-2.5 py-0.5">
            {t("{n} games", { n: games })}
          </span>
        </span>
        {excluded > 0 && (
          <span className="text-[11px] text-white/60">
            {t("{n} games spanning days are excluded", { n: excluded })}
          </span>
        )}
        {daily > 0 && (
          <span className="text-[11px] text-white/60">
            {t("{n} daily games are excluded", { n: daily })}
          </span>
        )}
      </div>
    </div>
  );
}

// calendar breakdown of the journey span: full months + leftover days
function journeyParts(firstUtc: number, lastUtc: number): { months: number; days: number } {
  const start = new Date(firstUtc);
  const end = new Date(lastUtc);
  let months = (end.getUTCFullYear() - start.getUTCFullYear()) * 12
    + (end.getUTCMonth() - start.getUTCMonth());
  if (end.getUTCDate() < start.getUTCDate()) months -= 1;
  if (months < 0) months = 0;
  const anchor = Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months, start.getUTCDate());
  const endDate = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
  const days = Math.max(0, Math.round((endDate - anchor) / 86_400_000));
  return { months, days };
}

export function JourneyPage({ user }: { user: string }) {
  const t = useT();
  const locale = useLocale();
  const [j, setJ] = useState<Journey | null>(null);
  const [countries, setCountries] = useState<CountriesSummary | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    api.journey(user)
      .then((d) => { if (!stop) { setJ(d); setErr(null); } })
      .catch((e) => { if (!stop) setErr(String(e)); });
    api.countries(user)
      .then((d) => { if (!stop) setCountries(d); })
      .catch(() => { /* flags are a nice-to-have, not a page blocker */ });
    return () => { stop = true; };
  }, [user]);

  if (err) {
    return (
      <div className="max-w-6xl mx-auto p-4">
        <Card><CardContent className="pt-4 text-sm text-muted-foreground">{err}</CardContent></Card>
      </div>
    );
  }
  if (!j) {
    return (
      <div className="max-w-6xl mx-auto p-4">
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
  const jp = j.journey.first_utc != null && j.journey.last_utc != null
    ? journeyParts(j.journey.first_utc, j.journey.last_utc) : null;
  const journeyLabel = jp == null ? "—"
    : jp.months > 0 && jp.days > 0 ? t("{m} months and {d} days", { m: jp.months, d: jp.days })
    : jp.months > 0 ? t("{m} months", { m: jp.months })
    : jp.days > 0 ? t("{d} days", { d: jp.days })
    : "—";
  // country leaderboard: top 12, split into two columns read top-down
  const topCountries = countries?.countries.slice(0, 12) ?? [];
  const maxCountryGames = Math.max(1, topCountries[0]?.games ?? 1);
  const countryHalf = Math.ceil(topCountries.length / 2);
  const countryCols = [topCountries.slice(0, countryHalf), topCountries.slice(countryHalf)];

  return (
    <div className="max-w-6xl mx-auto p-4 flex flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold">{t("My journey")}</h1>
        <p className="text-xs text-muted-foreground">
          {t("{n} games · {a} → {b}", { n: j.games, a: since, b: until })}
        </p>
      </div>

      {/* hero: total time on the board — the page's main card */}
      <HeroTime hours={hours} days={days} games={j.time.games_timed}
                excluded={j.time.excluded_long} daily={j.daily_games} />

      {/* fun stats grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat label={t("wins")} Icon={Trophy} chartVar="--success" value={String(j.record.wins)}
               sub={j.record.win_rate != null ? t("{p}% win rate", { p: j.record.win_rate }) : undefined} />
        <Stat label={t("losses")} Icon={ThumbsDown} chartVar="--destructive" value={String(j.record.losses)} />
        <Stat label={t("draws")} Icon={Equal} chartVar="--chart-3" value={String(j.record.draws)}
               sub={t("+{n} no result", { n: j.record.unknown })} />
        <Stat label={t("peak rating")} Icon={Crown} chartVar="--chart-4"
               value={j.peak_rating != null ? String(j.peak_rating) : "—"} />
        <Stat label={t("best win streak")} Icon={Flame} chartVar="--warning" value={String(j.streaks.best_win)} />
        <Stat label={t("worst loss streak")} Icon={TrendingDown} chartVar="--chart-5" value={String(j.streaks.worst_loss)} />
        <Stat label={t("journey")} Icon={Footprints} chartVar="--chart-2"
               value={journeyLabel}
               sub={t("since {date}", { date: since })} />
        <Stat label={t("most active")} Icon={Activity} chartVar="--chart-1"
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

      {/* countries met — games per opponent country, most played first */}
      {countries && countries.total_countries > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">
              {t("countries met — {n} countries", { n: countries.total_countries })}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <div className="grid grid-cols-1 gap-x-10 gap-y-1.5 text-sm sm:grid-cols-2">
              {countryCols.map((col, ci) => (
                <ol key={ci} className="flex flex-col gap-1.5">
                  {col.map((c, i) => {
                    const rank = ci * countryHalf + i + 1;
                    const name = countryName(c.code, locale);
                    return (
                      <li key={c.code} className="flex items-center gap-2">
                        <span className="w-4 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                          {rank}
                        </span>
                        <Flag code={c.code} className="h-3.5 w-[18px]" />
                        <span className="w-28 shrink-0 truncate sm:w-32" title={name}>{name}</span>
                        <div aria-hidden className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                          <div className="h-full rounded-full bg-primary"
                               style={{ width: `${Math.max((c.games / maxCountryGames) * 100, 3)}%` }} />
                        </div>
                        <span className="shrink-0 whitespace-nowrap text-right text-xs tabular-nums text-muted-foreground">
                          {t("{n} games", { n: c.games })}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              ))}
            </div>
            {countries.unknown_games > 0 && (
              <p className="mt-2 text-xs text-muted-foreground">
                {t("{n} games against opponents with no country on their profile",
                   { n: countries.unknown_games })}
              </p>
            )}
          </CardContent>
        </Card>
      )}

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