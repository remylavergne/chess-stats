import { useEffect, useState, type ReactNode } from "react";
import { api, type Account } from "@/lib/api";
import { GamesPage } from "@/pages/GamesPage";
import { GamePage } from "@/pages/GamePage";
import { DashboardPage } from "@/pages/DashboardPage";
import { HabitsPage } from "@/pages/HabitsPage";
import { DrillsPage } from "@/pages/DrillsPage";
import { CoachPage } from "@/pages/CoachPage";
import { OpponentsPage } from "@/pages/OpponentsPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { DeepAnalysisPage } from "@/pages/DeepAnalysisPage";
import { JourneyPage } from "@/pages/JourneyPage";
import { Segmented } from "@/components/Segmented";
import { SiteIcon, SITE_LABEL } from "@/components/SiteIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator,
  SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { registerFr, useLang, useT } from "@/lib/i18n";
import { Menu, X, Library, LayoutDashboard, Footprints, Microscope, Repeat, Dumbbell, MessageSquareText, Users, Settings, type LucideIcon } from "lucide-react";

const LS_KEY = "chessstats.user";

registerFr({
  "{count} {site} games": "{count} parties {site}",
  "your chess.com and lichess games, analyzed move by move on your own machine.":
    "vos parties de chess.com et de lichess, analysées coup par coup sur votre propre machine.",
  "libraries on this server": "bibliothèques sur ce serveur",
  game: "partie",
  games: "parties",
  "add another username…": "ajouter un autre utilisateur…",
  "chess.com or lichess username": "utilisateur chess.com ou lichess",
  add: "ajouter",
  start: "démarrer",
  "each session keeps its own games, favorites, drills and reports — picking one never changes another's data. Either handle of a session opens the same library.":
    "chaque session garde ses propres parties, favoris, entraînements et rapports — en choisir une ne modifie jamais les données d'une autre. Les deux pseudos d'une session ouvrent la même bibliothèque.",
  "signed in — data is per account": "connecté — les données sont par compte",
  "link a lichess username…": "lier un utilisateur lichess…",
  "lichess username for this session": "utilisateur lichess de cette session",
  "checking…": "vérification…",
  link: "lier",
  "{count} scheduled": "{count} programmés",
  "{count} closed / gone opponent account(s)": "{count} compte(s) adverse(s) fermé(s) / disparu(s)",
  analysis: "Analyse",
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

export default function App() {
  const t = useT();
  const { setAccount } = useLang();
  const [user, setUser] = useState<string | null>(
    () => localStorage.getItem(LS_KEY));
  const [name, setName] = useState("");
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [gameId, setGameId] = useState<number | null>(null);
  const [tab, setTab] = useState<"games" | "dashboard" | "journey" | "analysis" | "patterns" | "drills" | "coach" | "opponents" | "settings">("games");
  const [dueDrills, setDueDrills] = useState(0);
  const [watchBad, setWatchBad] = useState(0);
  // "link a lichess username…" inline form (POST /sessions)
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkName, setLinkName] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkErr, setLinkErr] = useState<string | null>(null);
  // burger menu (mobile): replaces the old fixed bottom tab bar under sm
  const [menuOpen, setMenuOpen] = useState(false);

  // accounts on the server (each with its own scoped library): drives the
  // login picker and the header switcher. Re-fetched whenever the picker is
  // (re)opened or the current account changes.
  useEffect(() => {
    api.accounts().then(setAccounts).catch(() => {});
  }, [user]);

  // interface language follows the signed-in account (each session's own
  // `language` setting; null on the login screen = the server-wide default)
  useEffect(() => { setAccount(user); }, [user, setAccount]);

  // nav badge: drills scheduled for now. 60s poll so scheduled ones show up
  // without a reload; cleared on entering the tab (re-fetched next interval).
  useEffect(() => {
    let stop = false;
    const tick = () => user &&
      api.drillsStats(user).then((s) => !stop && setDueDrills(s.due)).catch(() => {});
    tick();
    const h = setInterval(tick, 60_000);
    return () => { stop = true; clearInterval(h); };
  }, [user, tab]);

  // nav badge: opponents whose account watch says closed/gone (global — the
  // watch is server-wide, not per account). Light: one counters call.
  useEffect(() => {
    api.opponentsWatch().then((s) => setWatchBad(s.closed + s.gone)).catch(() => {});
  }, [tab]);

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
    analysis: Microscope, patterns: Repeat, drills: Dumbbell,
    coach: MessageSquareText, opponents: Users, settings: Settings,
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
    { v: "drills", label: t("drills"), icon: iconEl("drills", "size-3.5"), badge: dueDrills },
    { v: "coach", label: t("coach"), icon: iconEl("coach", "size-3.5") },
    { v: "opponents", label: t("opponents"), icon: iconEl("opponents", "size-3.5"), badge: watchBad,
      badgeTitle: t("{count} closed / gone opponent account(s)", { count: watchBad }) },
    { v: "settings", label: t("settings"), icon: iconEl("settings", "size-3.5") },
  ];
  const pickTab = (v: string) => {
    if (v === "drills") setDueDrills(0);
    setTab(v as typeof tab);
  };

  if (!user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-emerald-950 to-slate-900 text-slate-100">
        <Card className="w-[min(24rem,calc(100vw-2rem))]">
          <CardHeader>
            <CardTitle className="flex items-center gap-2.5"><img src="/favicon.svg" alt="" width={26} height={26} />chess-stats</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
              {t("your chess.com and lichess games, analyzed move by move on your own machine.")}
            </p>
            {accounts.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">
                  {t("libraries on this server")}
                </p>
                {accounts.map((a) => (
                  <Button key={a.username} variant="outline" className="justify-start"
                          onClick={() => { localStorage.setItem(LS_KEY, a.username); setUser(a.username); }}>
                    <span className="flex flex-wrap items-center gap-2">
                      <SiteTag source="chesscom" name={a.username} games={a.chesscom_games} />
                      {a.lichess_username && a.lichess_username !== a.username && (
                        <SiteTag source="lichess" name={a.lichess_username} games={a.lichess_games} />
                      )}
                    </span>
                    <span className="ml-auto text-xs text-muted-foreground">
                      {a.games} {a.games === 1 ? t("game") : t("games")}
                    </span>
                  </Button>
                ))}
              </div>
            )}
            <form className="flex gap-2" onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) {
                localStorage.setItem(LS_KEY, name.trim());
                setUser(name.trim());
              }
            }}>
              <Input value={name} onChange={(e) => setName(e.target.value)}
                     placeholder={accounts.length ? t("add another username…")
                                                  : t("chess.com or lichess username")}
                     autoFocus={accounts.length === 0} />
              <Button type="submit">{accounts.length ? t("add") : t("start")}</Button>
            </form>
            <p className="text-xs text-muted-foreground">
              {t("each session keeps its own games, favorites, drills and reports — picking one never changes another's data. Either handle of a session opens the same library.")}
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  // every game view counts as a visit (unseen tracking); fire-and-forget,
  // the badge updates on the next games-list load
  const openGame = (id: number) => {
    setGameId(id);
    api.visit(id, user).catch(() => {});
  };

  return (
    <div className="min-h-screen">
      {gameId == null ? (
        <>
          <div className="relative">
          <header className="max-w-6xl mx-auto px-4 pt-4 flex items-center gap-2 flex-wrap">
            <span className="mr-2 inline-flex items-center gap-2 font-semibold"><img src="/favicon.svg" alt="" width={22} height={22} />chess-stats</span>
            <button type="button" onClick={() => setMenuOpen((v) => !v)}
                    aria-label={t("sections")} aria-expanded={menuOpen} aria-controls="mobile-menu"
                    className="relative sm:hidden flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer">
              {menuOpen ? <X className="size-4" /> : <Menu className="size-4" />}
              {!menuOpen && (dueDrills > 0 || watchBad > 0) && (
                <span className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-emerald-600" aria-hidden="true" />
              )}
            </button>
            <span className="hidden sm:flex">
              <Segmented value={tab} onChange={pickTab} options={navOpts} />
            </span>
            <Select value={user} onValueChange={(v) => {
              setMenuOpen(false);
              if (v === "__add__") { localStorage.removeItem(LS_KEY); setUser(null); return; }
              if (v === "__link__") { setLinkOpen(true); setLinkErr(null); return; }
              if (v !== user) { setUser(v); localStorage.setItem(LS_KEY, v); setGameId(null); }
            }}>
              <SelectTrigger size="sm" aria-label={t("switch account")} title={t("switch account")}
                             className="ml-auto h-7 border-transparent bg-transparent hover:bg-muted">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                <SelectGroup>
                  <SelectLabel>{t("signed in — data is per account")}</SelectLabel>
                  {(accounts.some((a) => a.username === user)
                    ? accounts
                    : [{ self_player_id: 0, username: user, chesscom_username: null,
                         lichess_username: null,
                         games: 0, chesscom_games: 0, lichess_games: 0,
                         last_utc: null }, ...accounts])
                    .map((a) => (
                      <SelectItem key={a.username} value={a.username} textValue={a.username}>
                        <span className="flex items-center gap-3">
                          <SiteTag source="chesscom" name={a.username} games={a.chesscom_games} />
                          {a.lichess_username && a.lichess_username !== a.username && (
                            <SiteTag source="lichess" name={a.lichess_username} games={a.lichess_games} />
                          )}
                        </span>
                      </SelectItem>
                    ))}
                </SelectGroup>
                <SelectSeparator />
                <SelectItem value="__add__">{t("add another username…")}</SelectItem>
                {!accounts.some((a) => a.username === user && a.lichess_username) && (
                  <SelectItem value="__link__">{t("link a lichess username…")}</SelectItem>
                )}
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
          {tab === "games" ? (
            <GamesPage user={user} onOpen={openGame} />
          ) : tab === "dashboard" ? (
            <DashboardPage user={user} onOpen={openGame} />
          ) : tab === "analysis" ? (
            <DeepAnalysisPage user={user} onOpen={openGame} />
          ) : tab === "patterns" ? (
            <HabitsPage user={user} onOpen={openGame} />
          ) : tab === "drills" ? (
            <DrillsPage user={user} />
          ) : tab === "coach" ? (
            <CoachPage user={user} />
          ) : tab === "opponents" ? (
            <OpponentsPage onOpen={openGame} />
          ) : tab === "journey" ? (
            <JourneyPage user={user} />
          ) : (
            <SettingsPage user={user} onAccounts={setAccounts} />
          )}
        </>
      ) : (
        <GamePage gameId={gameId} user={user} onBack={() => setGameId(null)} />
      )}
    </div>
  );
}
