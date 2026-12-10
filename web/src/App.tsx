import { useEffect, useState } from "react";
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

  const navOpts: { v: typeof tab; label: string; badge?: number; badgeTitle?: string; title?: string }[] = [
    { v: "games", label: t("games") },
    { v: "dashboard", label: t("dashboard") },
    { v: "journey", label: t("journey") },
    { v: "analysis", label: t("analysis") },
    { v: "patterns", label: t("patterns") },
    { v: "drills", label: t("drills"), badge: dueDrills },
    { v: "coach", label: t("coach") },
    { v: "opponents", label: t("opponents"), badge: watchBad,
      badgeTitle: t("{count} closed / gone opponent account(s)", { count: watchBad }) },
    { v: "settings", label: t("settings") },
  ];
  const pickTab = (v: string) => {
    if (v === "drills") setDueDrills(0);
    setTab(v as typeof tab);
  };
  // mobile portrait: short labels so the seven tabs fit one row on a phone
  const mobileNavOpts = navOpts.map((o) =>
    o.v === "dashboard" ? { ...o, label: t("stats"), title: t("dashboard") }
    : o.v === "patterns" ? { ...o, label: t("habits"), title: t("patterns") }
    : o.v === "opponents" ? { ...o, label: t("opp"), title: t("Opponents — account watch") }
    : o.v === "settings" ? { ...o, label: "⚙", title: t("settings") }
    : o);

  if (!user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-emerald-950 to-slate-900 text-slate-100">
        <Card className="w-[min(24rem,calc(100vw-2rem))]">
          <CardHeader>
            <CardTitle>chess-stats</CardTitle>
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
          <header className="max-w-6xl mx-auto px-4 pt-4 flex items-center gap-2 flex-wrap">
            <span className="font-semibold mr-2">chess-stats</span>
            <span className="hidden sm:flex">
              <Segmented value={tab} onChange={pickTab} options={navOpts} />
            </span>
            <Select value={user} onValueChange={(v) => {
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
          {/* mobile portrait: fixed bottom tab bar — thumb-reachable, always
              visible, the Segmented nav above is hidden under sm */}
          <nav className="sm:hidden fixed inset-x-0 bottom-0 z-40 border-t bg-[var(--background)]/95 backdrop-blur supports-[backdrop-filter]:bg-[var(--background)]/80 pb-[env(safe-area-inset-bottom)]"
               aria-label={t("sections")}>
            <div className="grid grid-cols-9">
              {mobileNavOpts.map((o) => (
                <button key={o.v} onClick={() => pickTab(o.v)} aria-pressed={tab === o.v}
                        title={o.title ?? o.label}
                        className={`relative flex flex-col items-center gap-0.5 py-2 text-[11px] cursor-pointer ${
                          tab === o.v ? "text-foreground font-semibold" : "text-muted-foreground"}`}>
                  {o.label}
                  {o.badge != null && o.badge > 0 && tab !== o.v && (
                    <span className="absolute top-1 right-2 rounded-full bg-emerald-600 text-white text-[10px] leading-none px-1.5 py-0.5"
                          title={o.badgeTitle ?? t("{count} scheduled", { count: o.badge })}>{o.badge}</span>
                  )}
                </button>
              ))}
            </div>
          </nav>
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
          {/* layout spacer AFTER the page: keeps the fixed bottom bar above
              from covering the last card when scrolled to the end */}
          <div className="sm:hidden h-14" aria-hidden="true" />
        </>
      ) : (
        <GamePage gameId={gameId} user={user} onBack={() => setGameId(null)} />
      )}
    </div>
  );
}
