import { useEffect, useState } from "react";
import { api, type Account } from "@/lib/api";
import { GamesPage } from "@/pages/GamesPage";
import { GamePage } from "@/pages/GamePage";
import { DashboardPage } from "@/pages/DashboardPage";
import { HabitsPage } from "@/pages/HabitsPage";
import { DrillsPage } from "@/pages/DrillsPage";
import { CoachPage } from "@/pages/CoachPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { Segmented } from "@/components/Segmented";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator,
  SelectTrigger, SelectValue,
} from "@/components/ui/select";

const LS_KEY = "chessstats.user";

export default function App() {
  const [user, setUser] = useState<string | null>(
    () => localStorage.getItem(LS_KEY));
  const [name, setName] = useState("");
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [gameId, setGameId] = useState<number | null>(null);
  const [tab, setTab] = useState<"games" | "dashboard" | "patterns" | "drills" | "coach" | "settings">("games");
  const [dueDrills, setDueDrills] = useState(0);

  // accounts on the server (each with its own scoped library): drives the
  // login picker and the header switcher. Re-fetched whenever the picker is
  // (re)opened or the current account changes.
  useEffect(() => {
    api.accounts().then(setAccounts).catch(() => {});
  }, [user]);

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

  if (!user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-emerald-950 to-slate-900 text-slate-100">
        <Card className="w-96">
          <CardHeader>
            <CardTitle>chess-stats</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
              your chess.com games, analyzed move by move on your own machine.
            </p>
            {accounts.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">
                  libraries on this server
                </p>
                {accounts.map((a) => (
                  <Button key={a.username} variant="outline" className="justify-start"
                          onClick={() => { localStorage.setItem(LS_KEY, a.username); setUser(a.username); }}>
                    {a.username}
                    <span className="ml-auto text-xs text-muted-foreground">
                      {a.games} game{a.games === 1 ? "" : "s"}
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
                     placeholder={accounts.length ? "add another username…" : "chess.com username"}
                     autoFocus={accounts.length === 0} />
              <Button type="submit">{accounts.length ? "add" : "start"}</Button>
            </form>
            <p className="text-xs text-muted-foreground">
              each username keeps its own games, favorites, drills and reports —
              picking one never changes another's data.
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
            <Segmented value={tab}
                       onChange={(v) => { if (v === "drills") setDueDrills(0); setTab(v as typeof tab); }}
                       options={[
                         { v: "games", label: "games" },
                         { v: "dashboard", label: "dashboard" },
                         { v: "patterns", label: "patterns" },
                         { v: "drills", label: "drills", badge: dueDrills },
                         { v: "coach", label: "coach" },
                         { v: "settings", label: "settings" },
                       ]} />
            <Select value={user} onValueChange={(v) => {
              if (v === "__add__") { localStorage.removeItem(LS_KEY); setUser(null); return; }
              if (v !== user) { setUser(v); localStorage.setItem(LS_KEY, v); setGameId(null); }
            }}>
              <SelectTrigger size="sm" aria-label="switch account" title="switch account"
                             className="ml-auto h-7 border-transparent bg-transparent hover:bg-muted">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                <SelectGroup>
                  <SelectLabel>signed in — data is per account</SelectLabel>
                  {(accounts.some((a) => a.username === user)
                    ? accounts : [{ username: user, games: 0, last_utc: null }, ...accounts])
                    .map((a) => (
                      <SelectItem key={a.username} value={a.username} textValue={a.username}>
                        {a.username}
                        <span className="ml-2 text-xs text-muted-foreground">{a.games} games</span>
                      </SelectItem>
                    ))}
                </SelectGroup>
                <SelectSeparator />
                <SelectItem value="__add__">add another username…</SelectItem>
              </SelectContent>
            </Select>
          </header>
          {tab === "games" ? (
            <GamesPage user={user} onOpen={openGame} />
          ) : tab === "dashboard" ? (
            <DashboardPage user={user} onOpen={openGame} />
          ) : tab === "patterns" ? (
            <HabitsPage user={user} onOpen={openGame} />
          ) : tab === "drills" ? (
            <DrillsPage user={user} />
          ) : tab === "coach" ? (
            <CoachPage user={user} />
          ) : (
            <SettingsPage />
          )}
        </>
      ) : (
        <GamePage gameId={gameId} user={user} onBack={() => setGameId(null)} />
      )}
    </div>
  );
}
