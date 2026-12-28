import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { api, type Account, type NavBadgeKey } from "@/lib/api";
import { GamesPage } from "@/pages/GamesPage";
// Route-level code splitting: every page except the default tab loads on
// demand, keeping the initial chunk small — chessground/chess.js ride
// Drills/Game/Journey, recharts rides Dashboard/DeepAnalysis.
const GamePage = lazy(() => import("@/pages/GamePage").then((m) => ({ default: m.GamePage })));
const DashboardPage = lazy(() => import("@/pages/DashboardPage").then((m) => ({ default: m.DashboardPage })));
const DeepAnalysisPage = lazy(() => import("@/pages/DeepAnalysisPage").then((m) => ({ default: m.DeepAnalysisPage })));
const HabitsPage = lazy(() => import("@/pages/HabitsPage").then((m) => ({ default: m.HabitsPage })));
const DrillsPage = lazy(() => import("@/pages/DrillsPage").then((m) => ({ default: m.DrillsPage })));
const CoachPage = lazy(() => import("@/pages/CoachPage").then((m) => ({ default: m.CoachPage })));
const OpponentsPage = lazy(() => import("@/pages/OpponentsPage").then((m) => ({ default: m.OpponentsPage })));
const FairPlayPage = lazy(() => import("@/pages/FairPlayPage").then((m) => ({ default: m.FairPlayPage })));
const JourneyPage = lazy(() => import("@/pages/JourneyPage").then((m) => ({ default: m.JourneyPage })));
const SettingsPage = lazy(() => import("@/pages/SettingsPage").then((m) => ({ default: m.SettingsPage })));
const OpeningsPage = lazy(() => import("@/pages/OpeningsPage").then((m) => ({ default: m.OpeningsPage })));
import { Segmented } from "@/components/Segmented";
import { SyncProvider } from "@/components/SyncIndicator";
import { ReferencePrompt } from "@/components/ReferencePrompt";
import { ReferenceBuildIndicator } from "@/components/ReferenceBuildIndicator";
import {
  ActivityBell, ActivityIndicator, ActivityProvider, type ActivityTarget,
} from "@/components/ActivityIndicator";
import { BrandLogo } from "@/components/BrandLogo";
import { SiteIcon, SITE_LABEL } from "@/components/SiteIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator,
  SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { registerFr, useLang, useT } from "@/lib/i18n";
import { usePersistentState } from "@/lib/store";
import { Menu, X, Library, LayoutDashboard, Footprints, Microscope, Repeat, Dumbbell, MessageSquareText, Users, Settings, ShieldAlert, BookOpen, Sun, Moon, Monitor, type LucideIcon } from "lucide-react";

const LS_KEY = "chessstats.user";
type ThemeMode = "light" | "dark" | "system";

registerFr({
  "{count} {site} games": "{count} parties {site}",
  "your chess.com and lichess games, analyzed move by move on your own machine.":
    "vos parties de chess.com et de lichess, analysées coup par coup sur votre propre machine.",
  "libraries on this server": "bibliothèques sur ce serveur",
  game: "partie",
  games: "parties",
  "create a profile…": "créer un profil…",
  "your profile name": "le nom de votre profil",
  create: "créer",
  "creating…": "création…",
  "no handle linked yet": "aucun identifiant lié",
  "profile “{name}” created — add your usernames": "profil « {name} » créé — ajoutez vos identifiants",
  "chess.com username": "utilisateur chess.com",
  "lichess username": "utilisateur lichess",
  "link a {site} username…": "lier un utilisateur {site}…",
  "open the app": "ouvrir l'application",
  "handles can be linked later in Settings.": "les identifiants peuvent être liés plus tard dans les réglages.",
  "No username linked yet — add a chess.com or lichess handle to import your games.":
    "Aucun identifiant lié pour l'instant — ajoutez un identifiant chess.com ou lichess pour importer vos parties.",
  "open settings": "ouvrir les réglages",
  sections: "sections",
  "each profile keeps its own games, favorites, drills and reports — picking one never changes another's data. Linked handles open the same library.":
    "chaque profil garde ses propres parties, favoris, entraînements et rapports — en choisir un ne modifie jamais les données d'un autre. Les identifiants liés ouvrent la même bibliothèque.",
  "signed in — data is per account": "connecté — les données sont par compte",
  "link a lichess username…": "lier un pseudo lichess…",
  "lichess username for this session": "pseudo lichess de cette session",
  "checking…": "vérification…",
  link: "lier",
  "{count} scheduled": "{count} programmés",
  "{count} new drills due": "{count} nouvel(aux) exercice(s) à faire",
  "{count} new closed / gone opponent account(s)": "{count} nouveau(x) compte(s) adverse(s) fermé(s) / disparu(s)",
  "{count} new suspicious or worse opponent(s)": "{count} nouvel(aux) adversaire(s) suspect(s) ou pire",
  analysis: "Analyse",
  "dark mode": "mode sombre",
  "light mode": "mode clair",
  "theme": "thème",
  "system theme": "thème système",
});

// site logo + handle + that site's game count, repeated per linked handle
function SiteTag({ source, name, games }:
  { source: "chesscom" | "lichess"; name: string; games: number }) {
  const t = useT();
  return (
    <span className="flex items-center gap-1.5"
          title={t("{count} {site} games", { count: games, site: SITE_LABEL[source] })}>
      {/* lichess' mark is black line-art: give it a light chip so it reads
          on the dark theme too */}
      <SiteIcon site={source} />
      <span>{name}</span>
      <span className="text-xs text-muted-foreground tabular-nums">{games}</span>
    </span>
  );
}

/** Post-creation step on the login screen: link site handles now or later.
 * Each link goes through POST /sessions, which validates against the site's
 * public API before touching the DB. Skipping is fine — handles can be
 * linked later in Settings → This account. */
function ProfileWizard({ name, onDone }: { name: string; onDone: () => void }) {
  const t = useT();
  const [editing, setEditing] = useState<"chesscom" | "lichess" | null>(null);
  const [handle, setHandle] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [linked, setLinked] = useState<{
    chesscom: string | null; lichess: string | null;
  }>({ chesscom: null, lichess: null });

  async function link(source: "chesscom" | "lichess") {
    if (!handle.trim() || busy) return;
    setBusy(true); setErr(null);
    try {
      await api.linkSession(name, handle.trim(), source);
      setLinked((l) => ({ ...l, [source]: handle.trim() }));
      setEditing(null); setHandle("");
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e)
        .replace(/^4\d\d |^5\d\d /, ""));
    } finally { setBusy(false); }
  }

  const row = (source: "chesscom" | "lichess") => (
    <div className="flex items-center gap-2 text-sm">
      <SiteIcon site={source} />
      <span className="text-xs text-muted-foreground w-20 shrink-0">
        {SITE_LABEL[source]}
      </span>
      {linked[source] ? (
        <span className="flex items-center gap-1.5">
          <span className="font-medium">{linked[source]}</span>
          <span className="text-xs text-success">✓</span>
        </span>
      ) : editing === source ? (
        <>
          <Input value={handle} onChange={(e) => setHandle(e.target.value)}
                 placeholder={t(source === "chesscom"
                   ? "chess.com username"
                   : "lichess username")}
                 className="h-7 w-44" autoFocus />
          <Button variant="outline" size="sm" className="h-6 text-xs"
                  disabled={busy || !handle.trim()} onClick={() => link(source)}>
            {busy ? t("checking…") : t("link")}
          </Button>
          <Button variant="ghost" size="sm" className="h-6 text-xs" disabled={busy}
                  onClick={() => { setEditing(null); setHandle(""); setErr(null); }}>
            {t("cancel")}
          </Button>
        </>
      ) : (
        <Button variant="ghost" size="sm" className="h-6 text-xs" disabled={busy}
                onClick={() => { setEditing(source); setHandle(""); setErr(null); }}>
          {t("link a {site} username…", { site: SITE_LABEL[source] })}
        </Button>
      )}
    </div>
  );

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-foreground/10 bg-muted/40 p-3">
      <p className="text-sm font-medium">
        {t("profile “{name}” created — add your usernames", { name })}
      </p>
      {row("chesscom")}
      {row("lichess")}
      {err && <span className="text-xs text-destructive">{err}</span>}
      <div className="flex items-center gap-2">
        <Button size="sm" onClick={onDone}>{t("open the app")}</Button>
        <span className="text-xs text-muted-foreground">
          {t("handles can be linked later in Settings.")}
        </span>
      </div>
    </div>
  );
}

/** Suspense fallback for lazy pages: fixed-height placeholders so a tab
 * switch never shifts the layout (CLS) while the chunk downloads. */
function PageFallback() {
  return (
    <div className="max-w-6xl mx-auto px-4 pt-4 min-h-[60vh]" aria-busy="true">
      <div className="h-8 w-48 animate-pulse rounded-md bg-muted/60" />
      <div className="mt-4 h-40 animate-pulse rounded-xl bg-muted/40" />
      <div className="mt-4 h-64 animate-pulse rounded-xl bg-muted/40" />
    </div>
  );
}

export default function App() {
  const t = useT();
  const { setAccount } = useLang();
  const [user, setUser] = useState<string | null>(
    () => localStorage.getItem(LS_KEY));
  const [name, setName] = useState("");
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [gameId, setGameId] = useState<number | null>(null);
  // deep-link target move: set by openGame(id, ply) from list pages (coach
  // blunder rows); GamePage focuses it once the analysis lands
  const [gameFocusPly, setGameFocusPly] = useState<number | null>(null);
  const [tab, setTab] = useState<"games" | "dashboard" | "journey" | "analysis" | "patterns" | "openings" | "drills" | "coach" | "opponents" | "fairplay" | "settings">("games");
  const [openingFocus, setOpeningFocus] = useState<{ eco: string; name: string } | null>(null);
  const [settingsSection, setSettingsSection] = useState<string | null>(null);
  // nav badges: number of NEW items since this session last opened the tab
  // (server-side watermark, POST /nav/seen acknowledges on tab entry)
  const [navBad, setNavBad] = useState<Record<NavBadgeKey, number>>({
    drills: 0, opponents: 0, fairplay: 0,
  });
  // "link a lichess username…" inline form (POST /sessions)
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkName, setLinkName] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkErr, setLinkErr] = useState<string | null>(null);
  // profile creation (login screen): name → POST /profiles → wizard
  const [creating, setCreating] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);
  const [wizard, setWizard] = useState<string | null>(null); // new profile name
  // burger menu (mobile): replaces the old fixed bottom tab bar under sm
  const [menuOpen, setMenuOpen] = useState(false);

  // theme: light / dark / system, persisted per browser; "system" follows the
  // OS preference (prefers-color-scheme) and tracks live OS changes
  const [themeMode, setThemeMode] = usePersistentState<ThemeMode>("chessstats.theme", "system");
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  const dark = themeMode === "system" ? systemDark : themeMode === "dark";

  // accounts on the server (each with its own scoped library): drives the
  // login picker and the header switcher. Re-fetched whenever the picker is
  // (re)opened or the current account changes.
  useEffect(() => {
    api.accounts().then(setAccounts).catch(() => {});
  }, [user]);

  // interface language follows the signed-in account (each session's own
  // `language` setting; null on the login screen = the server-wide default)
  useEffect(() => { setAccount(user); }, [user, setAccount]);

  // dark-mode class on <html>, applied pre-paint (useLayoutEffect) so the
  // .dark palette takes over with no flash of the light theme
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  // nav badges ("to acknowledge"): how many items are new since this session
  // last opened the tab — server-side watermark, acked on tab entry and kept
  // acked while the tab stays open. Polled on sign-in (60s, paused while the
  // window is hidden) so newly due drills show up without a reload; entering
  // a badge tab only acks it (no extra GET, no fetch on other tab switches).
  const badgeTab: NavBadgeKey | null =
    tab === "drills" || tab === "opponents" || tab === "fairplay" ? tab : null;
  const badgeTabRef = useRef<NavBadgeKey | null>(badgeTab);
  badgeTabRef.current = badgeTab;
  useEffect(() => {
    if (!user) return;
    let stop = false;
    const refresh = () => {
      api.navBadges(user).then((r) => {
        if (stop) return;
        const open = badgeTabRef.current;
        setNavBad({
          drills: open === "drills" ? 0 : r.badges.drills.new,
          opponents: open === "opponents" ? 0 : r.badges.opponents.new,
          fairplay: open === "fairplay" ? 0 : r.badges.fairplay.new,
        });
      }).catch(() => {});
    };
    refresh();
    const h = setInterval(() => { if (!document.hidden) refresh(); }, 60_000);
    const onVis = () => { if (!document.hidden) refresh(); };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stop = true; clearInterval(h);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [user]);
  // entering a badge tab acknowledges it server-side and zeroes it locally
  // until the next poll confirms.
  useEffect(() => {
    if (!user || !badgeTab) return;
    setNavBad((prev) => (prev[badgeTab] === 0 ? prev : { ...prev, [badgeTab]: 0 }));
    api.navSeen(user, badgeTab).catch(() => {});
  }, [user, badgeTab]);

  // burger menu: Escape closes it
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenuOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  // section icons — one set shared by the burger menu and the desktop nav
  const sectionIcons: Record<typeof tab, LucideIcon> = {
    games: Library, dashboard: LayoutDashboard, journey: Footprints,
    analysis: Microscope, patterns: Repeat, openings: BookOpen, drills: Dumbbell,
    coach: MessageSquareText, opponents: Users, fairplay: ShieldAlert, settings: Settings,
  };
  const iconEl = (v: typeof tab, cls: string) => {
    const Icon = sectionIcons[v];
    return <Icon className={`${cls} shrink-0`} strokeWidth={2.25} />;
  };

  const navOpts: { v: typeof tab; label: string; icon?: ReactNode; badge?: number; badgeTitle?: string; title?: string }[] = [
    { v: "games", label: t("games"), icon: iconEl("games", "size-3.5") },
    { v: "dashboard", label: t("dashboard"), icon: iconEl("dashboard", "size-3.5") },
    { v: "journey", label: t("journey"), icon: iconEl("journey", "size-3.5") },
    { v: "analysis", label: t("analysis"), icon: iconEl("analysis", "size-3.5") },
    { v: "patterns", label: t("patterns"), icon: iconEl("patterns", "size-3.5") },
    { v: "openings", label: t("openings"), icon: iconEl("openings", "size-3.5") },
    { v: "drills", label: t("drills"), icon: iconEl("drills", "size-3.5"), badge: navBad.drills,
      badgeTitle: t("{count} new drills due", { count: navBad.drills }) },
    { v: "coach", label: t("coach"), icon: iconEl("coach", "size-3.5") },
    { v: "opponents", label: t("opponents"), icon: iconEl("opponents", "size-3.5"), badge: navBad.opponents,
      badgeTitle: t("{count} new closed / gone opponent account(s)", { count: navBad.opponents }) },
    { v: "fairplay", label: t("fair-play"), icon: iconEl("fairplay", "size-3.5"), badge: navBad.fairplay,
      badgeTitle: t("{count} new suspicious or worse opponent(s)", { count: navBad.fairplay }) },
    { v: "settings", label: t("settings"), icon: iconEl("settings", "size-3.5") },
  ];
  const pickTab = (v: string) => { setSettingsSection(null); setTab(v as typeof tab); };

  if (!user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-emerald-950 to-slate-900 text-slate-100">
        <Card className="w-[min(24rem,calc(100vw-2rem))] overflow-visible">
          <CardHeader>
            <CardTitle className="flex items-center gap-2.5"><BrandLogo size={26} />chess-stats</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
              {t("your chess.com and lichess games, analyzed move by move on your own machine.")}
            </p>
            {accounts.length > 0 && !wizard && (
              <div className="flex flex-col gap-1.5">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">
                  {t("libraries on this server")}
                </p>
                {accounts.map((a) => (
                  <Button key={a.self_player_id} variant="outline" className="justify-start"
                          onClick={() => { localStorage.setItem(LS_KEY, a.display_name);
                                           setUser(a.display_name); }}>
                    <span className="flex flex-col items-start gap-1">
                      <span className="font-medium">{a.display_name}</span>
                      {(a.chesscom_username || a.lichess_username) ? (
                        <span className="flex flex-wrap items-center gap-2">
                          {a.chesscom_username && (
                            <SiteTag source="chesscom" name={a.chesscom_username} games={a.chesscom_games} />)}
                          {a.lichess_username && (
                            <SiteTag source="lichess" name={a.lichess_username} games={a.lichess_games} />)}
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">{t("no handle linked yet")}</span>
                      )}
                    </span>
                    <span className="ml-auto text-xs text-muted-foreground">
                      {a.games} {a.games === 1 ? t("game") : t("games")}
                    </span>
                  </Button>
                ))}
              </div>
            )}
            {wizard ? (
              <ProfileWizard name={wizard} onDone={() => { localStorage.setItem(LS_KEY, wizard); setUser(wizard); }} />
            ) : (
              <form className="flex gap-2" onSubmit={async (e) => {
                e.preventDefault();
                const n = name.trim();
                if (!n || creating) return;
                setCreating(true); setCreateErr(null);
                try {
                  const r = await api.createProfile(n);
                  setName("");
                  setWizard(r.display_name);
                } catch (err) {
                  setCreateErr(String(err instanceof Error ? err.message : err)
                    .replace(/^4\d\d |^5\d\d /, ""));
                } finally { setCreating(false); }
              }}>
                <Input value={name} onChange={(e) => setName(e.target.value)}
                       placeholder={t("your profile name")}
                       autoFocus={accounts.length === 0} disabled={creating} />
                <Button type="submit" disabled={creating || !name.trim()}>
                  {creating ? t("creating…") : t("create")}
                </Button>
              </form>
            )}
            {createErr && !wizard && (
              <span className="text-xs text-destructive">{createErr}</span>
            )}
            <p className="text-xs text-muted-foreground">
              {t("each profile keeps its own games, favorites, drills and reports — picking one never changes another's data. Linked handles open the same library.")}
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  // every game view counts as a visit (unseen tracking); fire-and-forget,
  // the badge updates on the next games-list load
  const openGame = (id: number, focusPly?: number | null) => {
    setGameId(id);
    setGameFocusPly(focusPly ?? null);
    api.visit(id, user).catch(() => {});
  };

  // activity dock / bell targets: game detail, a settings section, or a tab
  const navigateActivity = (target: ActivityTarget) => {
    if (target.kind === "game") { openGame(target.gameId); return; }
    setGameId(null);
    if (target.kind === "settings") {
      setSettingsSection(target.section ?? null);
      setTab("settings");
    } else {
      setSettingsSection(null);
      setTab(target.tab);
    }
  };

  // current profile (the login identity may be a handle or the profile name)
  const me = accounts.find((a) => a.display_name === user);
  const noHandles = me != null && !me.chesscom_username && !me.lichess_username;

  return (
    <ActivityProvider onNavigate={navigateActivity}>
    <SyncProvider
      onDoneClick={() => { setGameId(null); setTab("games"); }}
      extra={<>
        <ActivityIndicator />
        <ReferenceBuildIndicator
          onOpenSettings={() => {
            setGameId(null); setSettingsSection("reference"); setTab("settings");
          }} />
      </>}>
    <div className="min-h-screen">
      {gameId == null ? (
        <>
          <div className="relative">
          <header className="max-w-6xl mx-auto px-4 pt-4 flex items-center gap-2 flex-wrap">
            <span className="mr-2 inline-flex items-center gap-2 font-semibold"><BrandLogo size={22} />chess-stats</span>
            <button type="button" onClick={() => setMenuOpen((v) => !v)}
                    aria-label={t("sections")} aria-expanded={menuOpen} aria-controls="mobile-menu"
                    className="relative sm:hidden flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer">
              {menuOpen ? <X className="size-4" /> : <Menu className="size-4" />}
              {!menuOpen && (navBad.drills > 0 || navBad.opponents > 0 || navBad.fairplay > 0) && (
                <span className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-emerald-600" aria-hidden="true" />
              )}
            </button>
            <span className="hidden sm:flex order-last basis-full">
              <Segmented value={tab} onChange={pickTab} options={navOpts} />
            </span>
            <Select value={user} onValueChange={(v) => {
              setMenuOpen(false);
              if (v === "__add__") { localStorage.removeItem(LS_KEY); setUser(null); return; }
              if (v === "__link__") { setLinkOpen(true); setLinkErr(null); return; }
              if (v !== user) { setUser(v); localStorage.setItem(LS_KEY, v); setGameId(null); }
            }}>
              <SelectTrigger size="sm" aria-label={t("switch account")}
                             className="ml-auto h-7 border-transparent bg-transparent hover:bg-muted">
                <SelectValue>{user}</SelectValue>
              </SelectTrigger>
              <SelectContent align="end" position="popper" className="w-72">
                <SelectGroup>
                  <SelectLabel>{t("signed in — data is per account")}</SelectLabel>
                  {(accounts.some((a) => a.display_name === user)
                    ? accounts
                    : [{ self_player_id: 0, username: user, display_name: user,
                         chesscom_username: null, lichess_username: null,
                         games: 0, chesscom_games: 0, lichess_games: 0,
                         last_utc: null }, ...accounts])
                    .map((a) => {
                      const label = a.display_name;
                      return (
                      <SelectItem key={a.self_player_id} value={label} textValue={label} hideIndicator className="data-[state=checked]:bg-secondary data-[state=checked]:focus:[&_span]:text-foreground">
                        <span className="flex flex-col gap-1">
                          <span className="font-medium">{label}</span>
                          {(a.chesscom_username || a.lichess_username) && (
                            <span className="grid grid-cols-[auto_auto_auto] items-center gap-x-1.5 gap-y-1">
                              {a.chesscom_username && (
                                <>
                                  <SiteIcon site="chesscom" />
                                  <span>{a.chesscom_username}</span>
                                  <span className="text-xs text-muted-foreground tabular-nums">{a.chesscom_games}</span>
                                </>
                              )}
                              {a.lichess_username && (
                                <>
                                  <SiteIcon site="lichess" />
                                  <span>{a.lichess_username}</span>
                                  <span className="text-xs text-muted-foreground tabular-nums">{a.lichess_games}</span>
                                </>
                              )}
                            </span>
                          )}
                        </span>
                      </SelectItem>
                    );})}
                </SelectGroup>
                <SelectSeparator />
                <SelectItem value="__add__">{t("create a profile…")}</SelectItem>
                {!accounts.some((a) => a.display_name === user && a.lichess_username) && (
                  <SelectItem value="__link__">{t("link a lichess username…")}</SelectItem>
                )}
              </SelectContent>
            </Select>
            <ActivityBell />
            <Select value={themeMode} onValueChange={(v) => setThemeMode(v as ThemeMode)}>
              <SelectTrigger size="sm" aria-label={t("theme")} title={t("theme")}
                className="gap-1 border-transparent bg-transparent px-2 hover:bg-muted">
                {themeMode === "light" && <Sun className="size-4" />}
                {themeMode === "dark" && <Moon className="size-4" />}
                {themeMode === "system" && <Monitor className="size-4" />}
              </SelectTrigger>
              <SelectContent align="end" position="popper">
                <SelectItem value="light" textValue={t("light mode")}>
                  <span className="flex items-center gap-2"><Sun className="size-4" />{t("light mode")}</span>
                </SelectItem>
                <SelectItem value="dark" textValue={t("dark mode")}>
                  <span className="flex items-center gap-2"><Moon className="size-4" />{t("dark mode")}</span>
                </SelectItem>
                <SelectItem value="system" textValue={t("system theme")}>
                  <span className="flex items-center gap-2"><Monitor className="size-4" />{t("system theme")}</span>
                </SelectItem>
              </SelectContent>
            </Select>
          </header>
            {menuOpen && (
              <>
                <div className="fixed inset-0 z-40 sm:hidden" aria-hidden="true"
                     onClick={() => setMenuOpen(false)} />
                <div id="mobile-menu" className="absolute inset-x-4 top-full z-50 mt-1 sm:hidden">
                  <div className="rounded-xl bg-card p-1.5 ring-1 ring-foreground/10 shadow-clay">
                    {navOpts.map((o) => {
                      return (
                        <button key={o.v} type="button"
                                onClick={() => { pickTab(o.v); setMenuOpen(false); }}
                                aria-pressed={tab === o.v}
                                className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-left cursor-pointer ${
                                  tab === o.v ? "bg-muted font-semibold text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                          {iconEl(o.v, "size-4")}
                          {o.label}
                          {o.badge != null && o.badge > 0 && (
                            <span className="ml-auto rounded-full bg-emerald-600 text-white text-[10px] leading-none px-1.5 py-0.5"
                                  title={o.badgeTitle ?? t("{count} scheduled", { count: o.badge })}>{o.badge}</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
          </div>
          {linkOpen && (
            <div className="max-w-6xl mx-auto px-4 pt-2 flex items-center gap-2 flex-wrap">
              <form className="flex gap-2 flex-wrap" onSubmit={(e) => {
                e.preventDefault();
                if (!linkName.trim() || linkBusy) return;
                setLinkBusy(true); setLinkErr(null);
                api.linkSession(user, linkName.trim()).then(() => {
                  setLinkOpen(false); setLinkName("");
                  api.accounts().then(setAccounts).catch(() => {});
                }).catch((err) => setLinkErr(String(err.message ?? err)))
                  .finally(() => setLinkBusy(false));
              }}>
                <Input value={linkName} onChange={(e) => setLinkName(e.target.value)}
                       placeholder={t("lichess username for this session")} autoFocus
                       className="h-8 w-64" />
                <Button type="submit" size="sm" variant="outline" disabled={linkBusy}>
                  {linkBusy ? t("checking…") : t("link")}
                </Button>
                <Button type="button" size="sm" variant="ghost"
                        onClick={() => { setLinkOpen(false); setLinkErr(null); }}>
                  {t("cancel")}
                </Button>
              </form>
              {linkErr && (
                <span className="text-xs text-destructive">
                  {linkErr.replace(/^4\d\d |^5\d\d /, "")}
                </span>
              )}
            </div>
          )}
          {noHandles && (
            <div className="max-w-6xl mx-auto px-4 pt-2">
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-foreground/10 bg-muted/40 px-3 py-2 text-sm">
                <span className="flex-1 text-muted-foreground">
                  {t("No username linked yet — add a chess.com or lichess handle to import your games.")}
                </span>
                <Button size="sm" variant="outline" onClick={() => setTab("settings")}>
                  {t("open settings")}
                </Button>
              </div>
            </div>
          )}
          <Suspense fallback={<PageFallback />}>
            {tab === "games" ? (
              <GamesPage user={user} onOpen={openGame} />
            ) : tab === "dashboard" ? (
              <DashboardPage user={user} onOpen={openGame}
                             onOpenOpening={(eco, name) => {
                               setOpeningFocus({ eco, name });
                               setTab("openings");
                             }} />
            ) : tab === "openings" ? (
              <OpeningsPage user={user} onOpen={openGame} initial={openingFocus} />
            ) : tab === "analysis" ? (
              <DeepAnalysisPage user={user} onOpen={openGame} />
            ) : tab === "patterns" ? (
              <HabitsPage user={user} onOpen={openGame}
                          onGoDrills={() => { setGameId(null); setTab("drills"); }} />
            ) : tab === "drills" ? (
              <DrillsPage user={user} />
            ) : tab === "coach" ? (
              <CoachPage user={user} onOpen={openGame} />
            ) : tab === "opponents" ? (
              <OpponentsPage onOpen={openGame} />
            ) : tab === "fairplay" ? (
              <FairPlayPage user={user} onOpen={openGame} />
            ) : tab === "journey" ? (
              <JourneyPage user={user} />
            ) : (
              <SettingsPage user={user} onAccounts={setAccounts}
                            onRenamed={(n) => { setUser(n); localStorage.setItem(LS_KEY, n); }}
                            profileName={me?.display_name ?? user}
                            focusSection={settingsSection} />
            )}
          </Suspense>
        </>
      ) : (
        <Suspense fallback={<PageFallback />}>
          <GamePage gameId={gameId} user={user} focusPly={gameFocusPly}
                    onBack={() => setGameId(null)} onOpenOther={openGame} />
        </Suspense>
      )}
      <ReferencePrompt />
    </div>
    </SyncProvider>
    </ActivityProvider>
  );
}
