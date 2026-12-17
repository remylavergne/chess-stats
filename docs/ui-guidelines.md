# UI guidelines (charte graphique)

Apply these rules to every new page, card or feature in `web/`. The app's
look is: **clay cards, chart-tinted icon circles, one canonical stat tile**.
When in doubt, copy an existing page (`DashboardPage`, `JourneyPage`,
`FairPlayPage`, `DeepAnalysisPage`) rather than inventing a new style.

## 1. Design tokens (`web/src/index.css`)

Always use the CSS variables; never hardcode hex colors.

| token | role |
| --- | --- |
| `--background`, `--foreground` | page canvas / text |
| `--card`, `--card-foreground` | card surface / text |
| `--muted`, `--muted-foreground` | muted fills / labels and secondary text |
| `--border`, `--ring` | hairlines, focus ring |
| `--primary` | brand indigo (accent, selected state, main data series) |
| `--chart-1` … `--chart-5` | categorical series colors (`indigo`, `purple`, `periwinkle`, `deep indigo`, `dark indigo`) |
| `--success` | positive outcomes (wins, positive material, improving, comebacks) |
| `--error` / `--destructive` | negative outcomes (losses, blunders, chokes, declining, suspicious) |
| `--warning` | caution / watch / streaks |
| `--accent` | purple accent (fair-play / secondary highlights) |

- Card shell: `rounded-xl bg-card text-card-foreground ring-1 ring-foreground/10 shadow-clay`
  — that is exactly `<Card>` from `@/components/ui/card` (or the `StatTile`).
- Tinted fills: `color-mix(in oklab, <color> 15%, transparent)` (never a
  separate alpha palette).

## 2. Stat tiles — the canonical component

Every KPI / number card is a `<StatTile>` from `@/components/StatTile`.
**Never re-implement a local `Stat` / `LevelTile` / `StatTile`** — that is how
four slightly different tile styles appeared before.

```tsx
<StatTile label={t("avg win chance")} Icon={Gauge} color="var(--chart-1)"
          value="64 %" sub="volatility 0.051" />
```

Anatomy (in order):
1. micro-label row: `text-xs font-semibold uppercase tracking-wide text-muted-foreground`,
   reserved height (`min-h-[2.5em]`) so values align across a grid row;
2. value row: 32 px circle tinted with the icon color (`color` prop, `color-mix`
   15 %) holding a 16 px lucide icon (`strokeWidth={2.25}`), then the value
   (`text-2xl font-bold tabular-nums`). `tone` optionally colors the value
   itself when the number carries a semantic status (positive/negative/trend);
3. optional sub-line (`text-xs text-muted-foreground`).

`size="sm"` is the compact variant, only for modals (`SubjectCheckPanel`).

### Icon & color mapping

Pick the **meaning first**, then a color:

| meaning | color | example icons |
| --- | --- | --- |
| volume / general / average | `var(--chart-1)` | `Swords`, `Gauge`, `ClipboardCheck` |
| count / percentage / balance | `var(--chart-2)` | `ListChecks`, `Scale`, `Equal` |
| neutral variety | `var(--chart-3)` / `var(--chart-4)` / `var(--chart-5)` | `Lock`, `Zap`, `Activity` |
| positive outcome | `var(--success)` | `Trophy`, `TrendingUp`, `HeartPulse`, `CircleCheck` |
| negative outcome | `var(--error)` | `TrendingDown`, `HeartCrack`, `Flame`, `TriangleAlert` |
| caution / watch | `var(--warning)` | `Eye`, `Flame` (streak) |
| unknown / not enough data | `var(--muted-foreground)` | `HelpCircle`, `Minus` |

Lucide icons only; icon size is always the component's job (don't override).
Grid sizes: `grid grid-cols-2 md:grid-cols-3/4 gap-3` (KPI rows) or
`grid-cols-2 sm:grid-cols-3 lg:grid-cols-6` (fair-play levels).

## 3. Page layout

- Content container: `max-w-6xl mx-auto p-4 flex flex-col gap-4`.
- Header: `h1` `text-lg font-semibold` + one-line sub `text-xs text-muted-foreground`
  (counts, date range). Filters (`Segmented` / `ToggleSet`) sit right-aligned
  on the same row (`flex items-end justify-between gap-3 flex-wrap`).
- Section cards: `<Card>` with `CardHeader py-3`, `CardTitle text-base` and an
  optional subtitle line (`p text-xs text-muted-foreground`) inside the header;
  content in `<CardContent>`.
- Lists of clickable rows: full-width `<button className="flex items-center gap-2 w-full text-left px-2 py-1 rounded-md hover:bg-muted/60 …">`.
- Every derived metric gets a plain-language explanation — see §5.

## 4. Controls

- `Segmented` (`@/components/Segmented`) for mutually exclusive filters;
  `ToggleSet` for multi-select (skill axes).
- `Button` variants from `@/components/ui/button` (default = primary action).
- Icon-only buttons always carry `aria-label` + `title`.
- Busy state: `Loader2 className="size-3.5 animate-spin"`; destructive
  confirmations use the `destructive` variant.

## 5. Explainability (`How` / `Def`)

Any non-obvious number must be explainable in place:

```tsx
<How storeKey="chessstats.how.<page>.<section>">
  <Def term={t("engine agreement")}>{t("share of all your moves where you played Stockfish's top choice.")}</Def>
</How>
```

`storeKey` persists the collapsed state per section. Tooltips (`UiTooltip`)
for inline terms. Never show a metric without saying what it measures.

## 6. Charts (Recharts)

- Series colors `var(--chart-1)` … `var(--chart-5)`, positive
  `var(--success)`, negative `var(--error)`.
- Grid `strokeDasharray="3 3" stroke="var(--border)"`; axis ticks
  `fontSize: 11, fill: "var(--muted-foreground)"`.
- Shared tooltip style: `{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }`.
- Keep card height in the `h-48`–`h-64` range; one idea per chart.
- Sort categories by the displayed magnitude; when comparing counts, add
  proportional bars (see the Journey countries leaderboard).

## 7. Flags & countries

Use `<Flag code={…} className="h-3.5 w-[18px]" />` + `countryName(code, locale)`
from `@/components/Flag` (bundled flag-icons SVGs — works on Windows too,
never emoji flags). Unknown codes fall back to a small text badge.

## 8. Internationalization

- Every user-visible string goes through `t("english key")`.
- Page-local FR strings are registered at the top of the page with
  `registerFr({ "English": "Français", … })`; shared glossary keys live in the
  component that owns the concept (`FairPlayDot`, `OpponentWatchBadge`, …).
- Keep FR and EN in sync in the same edit; format numbers/dates with the
  user's `locale` (`toLocaleString(locale)`).

## 9. States

- Loading: `"…"` or a pulse skeleton, never a blank page.
- Empty: muted one-liner explaining what to do (`no games in this window`).
- Error: `text-sm text-destructive` (do not hide errors).
- Every mutable async action has a visible busy state.

## 10. Landing page (`landing/`)

- Self-contained single HTML file: no external requests, bundled fonts, the
  same clay tokens as the app (`--card`, `--primary`, `--chart-*`).
- Screenshots are captured live from the running app (cropped card elements)
  and stored in `landing/assets/frag-*.png`; keep alt text meaningful.
- New features get a bento card only when they are visible and selling:
  title in plain words, 2–3 sentence description, real screenshot.

## 11. Checklist for a new UI feature

- [ ] Page header + filters per §3; container `max-w-6xl`.
- [ ] All stat tiles use `StatTile` with an icon + semantic color (§2).
- [ ] Non-obvious metrics have `How`/`Def` or a tooltip (§5).
- [ ] Strings in EN + FR; numbers/dates localized.
- [ ] Loading / empty / error / busy states covered.
- [ ] `cd web && npx tsc -b` clean (`tsc --noEmit` alone misses `tsc -b` errors).
- [ ] Checked in a real browser at desktop (1365 px) and mobile (390 px).
- [ ] `CHANGELOG.md` updated (and `FEATURES.md` if user-visible behaviour changed).
