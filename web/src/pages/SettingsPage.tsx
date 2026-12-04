import { useEffect, useState } from "react";
import {
  api, type DbLocation, type LlmSettings, type PurgeStatus, type SettingsTestResult,
} from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Segmented } from "@/components/Segmented";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";

/** one text field + helper line; placeholder shows where the current value
 * comes from (env or code default) when it differs from what's stored */
function Field({ label, hint, value, onChange, type = "text", placeholder }: {
  label: string; hint: string; value: string; onChange: (v: string) => void;
  type?: string; placeholder?: string;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-sm font-medium">{label}</span>
      <Input type={type} value={value} placeholder={placeholder}
             onChange={(e) => onChange(e.target.value)} />
      <span className="text-xs text-muted-foreground">{hint}</span>
    </label>
  );
}

/** where the SQLite file lives, and the only way to move it. The server
 * re-points live: copy (VACUUM INTO) or start fresh, old file kept as backup. */
function DbCard() {
  const [db, setDb] = useState<DbLocation | null>(null);
  const [path, setPath] = useState("");
  const [mode, setMode] = useState<"move" | "new">("move");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api.dbLocation().then(setDb)
      .catch((e) => setErr(String(e instanceof Error ? e.message : e)));
  }, []);

  async function apply() {
    if (!path.trim()) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await api.setDbLocation(path.trim(), mode);
      setMsg(mode === "move"
        ? `moved — ${r.games} games now at ${r.path}. The old file stays on disk as a backup; delete it when you are sure.`
        : `new empty database now at ${r.path}. The old one stays where it was (the redirect follows it: set it back by pointing this field at it… after deleting its .location sidecar).`);
      setPath("");
      setDb(await api.dbLocation());
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Database</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm">
          {db ? (
            <>
              <code className="break-all">{db.path}</code>
              {db.size_bytes != null && (
                <span className="text-xs text-muted-foreground">
                  {" "}&nbsp;·&nbsp;{(db.size_bytes / 1048576).toFixed(0)} MB
                </span>
              )}
              {db.redirected && (
                <span className="block text-xs text-muted-foreground">
                  (the server was started pointing at <code>{db.opened_as}</code>
                  &nbsp;— a redirect there follows this file)
                </span>
              )}
            </>
          ) : "loading…"}
        </p>
        <Field label="New path" value={path} onChange={setPath}
               placeholder="/absolute/path/to/chessstats.db"
               hint="Absolute path on the machine running the server (start with / or ~), ending in .db. Parent folders are created; an existing file there is never overwritten." />
        <Segmented label="on change" value={mode}
                   onChange={(v) => setMode(v as "move" | "new")}
                   options={[
                     { v: "move", label: "move data here", title: "copy the current database (games, analyses, favorites, drills) to the new path — the recommended choice" },
                     { v: "new", label: "start a new database", title: "empty database at the new path — the old one stays on disk untouched" },
                   ]} />
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={apply} disabled={busy || !path.trim()}>
            {busy ? "applying…" : mode === "move" ? "Move database" : "Create new database"}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Takes effect immediately — no restart. A consistent snapshot is copied
          (VACUUM INTO), verified against the live game count, then the server
          switches over and leaves a redirect at the old path so the usual
          startup command keeps finding the data. The old file is never
          deleted: clean it up yourself once you are happy. Moving is blocked
          while a sync/analysis job is running.
        </p>
        {msg && !err && <p className="text-sm text-success">{msg}</p>}
        {err && <p className="text-sm text-destructive">{err}</p>}
      </CardContent>
    </Card>
  );
}

/** Storage retention: the server sweeps regeneratable caches off games
 * older than the window once a day when enabled — generated LLM text
 * (moment explanations, debrief, coach chat) and/or the cached position
 * embeddings (the Patterns page cache, by far the biggest table). Games,
 * moves and engine analysis always stay. "Run now" does the same on the
 * spot; disabled halves are left alone. */
function StorageCard({ days, enabled, embeddings, onDays, onEnabled,
                       onEmbeddings }: {
  days: number; enabled: boolean; embeddings: boolean;
  onDays: (v: number) => void; onEnabled: (v: boolean) => void;
  onEmbeddings: (v: boolean) => void;
}) {
  const [st, setSt] = useState<PurgeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api.purgeStatus().then(setSt)
      .catch((e) => setErr(String(e instanceof Error ? e.message : e)));
  }, [days]);

  async function runNow() {
    const due = (enabled && st && st.games_due) || 0;
    const dueEmb = (embeddings && st && st.embed_positions_due) || 0;
    const dueStale = (embeddings && st && st.stale_vectors_due) || 0;
    if (due > 0 || dueEmb > 0 || dueStale > 0) {
      const parts: string[] = [];
      if (due > 0) parts.push(`the AI coach text (moment explanations, debrief, chat) of ${due} game${due === 1 ? "" : "s"}`);
      if (dueEmb + dueStale > 0) parts.push(`${(dueEmb + dueStale).toLocaleString()} cached position embeddings${dueStale > 0 ? ` (including ${dueStale.toLocaleString()} rows of superseded embedding models)` : ""}`);
      if (!window.confirm(`Delete ${parts.join(" and ")} older than ${st!.days} days? ` +
        `The games themselves stay, and both caches regenerate: text on the ` +
        `game page, embeddings on the next refresh.`)) {
        return;
      }
    }
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await api.purgeRun();
      const bits: string[] = [];
      if (r.games) bits.push(`coach notes on ${r.games} game${r.games === 1 ? "" : "s"}`);
      if (r.positions) bits.push(`embeddings of ${r.positions.toLocaleString()} position${r.positions === 1 ? "" : "s"}`);
      if (r.stale_vectors) bits.push(`${r.stale_vectors.toLocaleString()} superseded-model vector row${r.stale_vectors === 1 ? "" : "s"}`);
      setMsg(bits.length
        ? `cleared ${bits.join(" + ")}` +
          (r.freed_bytes != null
            ? ` — ${(r.freed_bytes / 1048576).toFixed(0)} MB back on disk`
            : "") + (r.vacuum_error ? ` (compact deferred: ${r.vacuum_error})` : "")
        : "nothing older than the window to clear");
      setSt(await api.purgeStatus());
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Storage — retention</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <label className="flex flex-col gap-1">
          <Select value={String(days)}
                  onValueChange={(v) => onDays(Number(v))}>
            <SelectTrigger size="sm" className="w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="30">1 month</SelectItem>
              <SelectItem value="90">3 months</SelectItem>
              <SelectItem value="180">6 months</SelectItem>
              <SelectItem value="365">1 year</SelectItem>
              <SelectItem value="730">2 years</SelectItem>
              <SelectItem value="1095">3 years</SelectItem>
            </SelectContent>
          </Select>
          <span className="text-xs text-muted-foreground">
            Games, moves and engine analysis always stay — only what the
            server regenerates itself is shed past this window. The sweep
            runs once a day; Save first to activate. Off by default.
          </span>
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1 size-5" checked={enabled}
                 onChange={(e) => onEnabled(e.target.checked)} />
          <span className="text-sm">
            <span className="font-medium">Delete AI coach text</span>
            <span className="block text-xs text-muted-foreground">
              Moment explanations, the debrief and each game&rsquo;s coach
              chat of older games. The game page regenerates them on
              demand. {st != null &&
                `${st.games_due.toLocaleString()} game(s) due.`}
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1 size-5" checked={embeddings}
                 onChange={(e) => onEmbeddings(e.target.checked)} />
          <span className="text-sm">
            <span className="font-medium">Delete position embeddings</span>
            <span className="block text-xs text-muted-foreground">
              The Patterns page cache — by far the heaviest table. Only
              positions seen exclusively in older games go; the next
              refresh re-embeds anything inside the window (Patterns then
              describes recent history). Vectors of superseded embedding
              models are always swept too. {st != null &&
                `${(st.embed_positions_due + st.stale_vectors_due).toLocaleString()} row(s) due.`}
            </span>
          </span>
        </label>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={runNow} disabled={busy}>
            {busy ? "sweeping…" : "Run sweep now"}
          </Button>
          {st?.last_run_utc && (
            <span className="text-xs text-muted-foreground">
              last sweep {new Date(st.last_run_utc).toLocaleString()}
            </span>
          )}
        </div>
        {msg && !err && <p className="text-sm text-success">{msg}</p>}
        {err && <p className="text-sm text-destructive">{err}</p>}
      </CardContent>
    </Card>
  );
}

export function SettingsPage() {
  const [s, setS] = useState<LlmSettings | null>(null);
  const [env, setEnv] = useState<Partial<LlmSettings>>({});
  const [defaults, setDefaults] = useState<LlmSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [test, setTest] = useState<SettingsTestResult | null>(null);

  useEffect(() => {
    api.settings().then((r) => {
      setS(r.settings); setEnv(r.env); setDefaults(r.defaults);
    }).catch((e) => setErr(String(e instanceof Error ? e.message : e)));
  }, []);

  const set = <K extends keyof LlmSettings>(k: K, v: LlmSettings[K]) =>
    setS((prev) => (prev ? { ...prev, [k]: v } : prev));

  async function save() {
    if (!s) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await api.saveSettings(s);
      setS(r.settings);
      setMsg("saved");
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  async function runTest() {
    setTesting(true); setErr(null); setTest(null);
    try {
      setTest(await api.testSettings());
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setTesting(false);
    }
  }

  if (!s) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-6">
        <p className="text-sm text-muted-foreground">{err ?? "loading…"}</p>
      </div>
    );
  }

  // a field whose value is currently coming from env, not a saved row
  const envHint = (k: keyof LlmSettings) =>
    env[k] !== undefined && defaults && s[k] === env[k]
      ? " (from environment)" : "";

  return (
    <div className="max-w-3xl mx-auto px-4 py-6 flex flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold">Settings — LLM</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Which model writes the coach debriefs, moment explanations and
          reports, and which model embeds positions for the Patterns page.
          Saved in the database and used on the next call — no restart.
          Resolution per field: saved value &gt; environment variable
          (CHESSSTATS_LLM_URL / _LLM_MODEL / _EMBED_URL) &gt; built-in default.
        </p>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Chat model</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Field label="Base URL" value={s.llm_url} placeholder={defaults?.llm_url}
                 onChange={(v) => set("llm_url", v)}
                 hint={`No trailing slash needed. Ollama: http://localhost:11434/v1 (OpenAI format) or http://localhost:11434 (ollama format). LM Studio: http://localhost:1234/v1.${envHint("llm_url")}`} />
          <Field label="Model name" value={s.llm_model} placeholder={defaults?.llm_model}
                 onChange={(v) => set("llm_model", v)}
                 hint={`Exactly as the server knows it, e.g. qwen3.8-flash-next-iq3_s or llama3.1:8b.${envHint("llm_model")}`} />
          <label className="flex flex-col gap-1">
            <span className="text-sm font-medium">API format</span>
            <Select value={s.api_format}
                    onValueChange={(v) => set("api_format", v as LlmSettings["api_format"])}>
              <SelectTrigger size="sm" className="w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="openai">openai (/chat/completions)</SelectItem>
                <SelectItem value="ollama">ollama (/api/chat)</SelectItem>
              </SelectContent>
            </Select>
            <span className="text-xs text-muted-foreground">
              openai works for llama.cpp, LM Studio and Ollama&rsquo;s /v1 shim.
              Pick ollama only when pointing at bare Ollama without /v1.
            </span>
          </label>
          <Field label="API key" type="password" value={s.api_key}
                 placeholder="not set" onChange={(v) => set("api_key", v)}
                 hint="Sent as Authorization: Bearer &lt;key&gt; when set. Local servers usually need none; stored plaintext in the local DB." />
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Field label="Temperature" type="number" value={String(s.temperature)}
                   placeholder={String(defaults?.temperature)}
                   onChange={(v) => set("temperature", Number(v))}
                   hint="0–2. Lower = more deterministic." />
            <Field label="Max tokens" type="number" value={String(s.max_tokens)}
                   placeholder={String(defaults?.max_tokens)}
                   onChange={(v) => set("max_tokens", Number(v))}
                   hint="64–32000. Reports override this (3400); reasoning models spend tokens on thinking." />
            <Field label="Timeout (s)" type="number" value={String(s.timeout)}
                   placeholder={String(defaults?.timeout)}
                   onChange={(v) => set("timeout", Number(v))}
                   hint="5–600. Slow local models need more." />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Embeddings (Patterns page)</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Field label="Embed URL" value={s.embed_url} placeholder={defaults?.embed_url}
                 onChange={(v) => set("embed_url", v)}
                 hint={`Ollama-native: http://localhost:11434/api/embed. Empty disables embeddings.${envHint("embed_url")}`} />
          <Field label="Embed model" value={s.embed_model} placeholder={defaults?.embed_model}
                 onChange={(v) => set("embed_model", v)}
                 hint="Vector cache is keyed by this name." />
          <p className="text-xs text-warning">
            Changing the embed model re-embeds every position on the next
            refresh (minutes with local Ollama); old vectors are kept but unused.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Automatic sync</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <label className="flex items-center gap-2">
            <input type="checkbox" className="size-5" checked={s.auto_sync_enabled}
                   onChange={(e) => set("auto_sync_enabled", e.target.checked)} />
            <span className="text-sm font-medium">Fetch + analyze new games automatically</span>
          </label>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Field label="Interval (hours)" type="number" value={String(s.auto_sync_interval_hours)}
                   placeholder={String(defaults?.auto_sync_interval_hours)}
                   onChange={(v) => set("auto_sync_interval_hours", Number(v))}
                   hint="1–168. Timer restarts on every sync, manual ↻ included." />
            <Field label="Username" value={s.sync_account} placeholder="chess.com or lichess username"
                   onChange={(v) => set("sync_account", v)}
                   hint="One handle is enough — it syncs every account linked to that session. Empty = auto-sync stays off even when the box is checked." />
          </div>
          <p className="text-xs text-muted-foreground">
            The server checks every minute and runs the same fetch + engine
            analysis as the ↻ refresh button. Takes effect without a restart.
          </p>
        </CardContent>
      </Card>

      <StorageCard days={s.purge_older_than_days} enabled={s.purge_enabled}
                   embeddings={s.purge_embeddings_enabled}
                   onDays={(v) => set("purge_older_than_days", v)}
                   onEnabled={(v) => set("purge_enabled", v)}
                   onEmbeddings={(v) => set("purge_embeddings_enabled", v)} />

      <DbCard />

      <div className="flex items-center gap-2">
        <Button onClick={save} disabled={busy}>{busy ? "saving…" : "Save"}</Button>
        <Button variant="outline" onClick={runTest} disabled={testing}>
          {testing ? "testing…" : "Test connection"}
        </Button>
        {msg && !err && <span className="text-sm text-success">{msg}</span>}
        {err && <span className="text-sm text-destructive">{err}</span>}
      </div>

      {test && (
        <Card>
          <CardContent className="pt-4 flex flex-col gap-1">
            <p className="text-sm">
              Chat:{" "}
              {test.ok ? (
                <span className="text-success">
                  ok — {test.model} @ {test.llm_url} in {test.ms} ms
                </span>
              ) : (
                <span className="text-destructive">{test.error}</span>
              )}
            </p>
            <p className="text-sm">
              Embeddings:{" "}
              {test.embeddings_ok === null ? (
                <span className="text-muted-foreground">disabled</span>
              ) : test.embeddings_ok ? (
                <span className="text-success">ok</span>
              ) : (
                <span className="text-destructive">{test.embeddings_error}</span>
              )}
            </p>
            <p className="text-xs text-muted-foreground">
              Tests run against the saved settings — save first if you just edited.
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
