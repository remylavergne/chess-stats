// Locks the fetch wrapper's error contract (FastAPI `detail` extraction,
// ApiError status) and the URL/method/payload contract of every api method
// — a renamed route or changed query parameter breaks callers silently
// otherwise.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { api, ApiError, clockText, evalBar, evalText, LABELS, LABEL_ORDER, type Move } from "../src/lib/api.ts";

function reply(body: unknown, init: { status?: number; text?: string } = {}) {
  const status = init.status ?? 200;
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: "ERR",
    json: async () => body,
    text: async () => init.text ?? JSON.stringify(body),
  } as unknown as Response;
}

describe("fetch wrapper", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  test("returns parsed JSON on success", async () => {
    const f = vi.fn(async () => reply({ ok: 1 }));
    vi.stubGlobal("fetch", f);
    await expect(api.accounts()).resolves.toEqual({ ok: 1 });
    expect(f).toHaveBeenCalledWith("/api/accounts", undefined);
  });

  test("surfaces FastAPI's detail sentence and the HTTP status", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      reply({ detail: "no such game" }, { status: 404 })));
    await expect(api.analysis(99)).rejects.toMatchObject({
      name: "ApiError", message: "no such game", status: 404,
    });
    try { await api.analysis(99); } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).status).toBe(404);
    }
  });

  test("non-string detail (422 array) falls back to the raw body, never JSON noise", async () => {
    const raw = JSON.stringify({ detail: [{ loc: ["body", "x"] }] });
    vi.stubGlobal("fetch", vi.fn(async () =>
      reply(null, { status: 422, text: raw })));
    await expect(api.accounts()).rejects.toThrow(raw);
  });

  test("non-JSON error body is kept verbatim; empty body uses statusText", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      reply(null, { status: 500, text: "<html>boom</html>" })));
    await expect(api.accounts()).rejects.toThrow("<html>boom</html>");
    vi.stubGlobal("fetch", vi.fn(async () =>
      reply(null, { status: 503, text: "" })));
    await expect(api.accounts()).rejects.toThrow("ERR");
  });

  test("account names are URL-encoded in paths and queries", async () => {
    const f = vi.fn(async () => reply({}));
    vi.stubGlobal("fetch", f);
    await api.overview("a b&c");
    expect(f).toHaveBeenLastCalledWith(
      "/api/dashboard/overview?account=a%20b%26c", undefined);
  });
});

// [method, applied args, expected URL, expected method, expected parsed body]
type Row = [keyof typeof api, unknown[], string, string, unknown?];
const P = JSON.stringify.bind(JSON);
const BODY: Row[] = [
  ["accounts", [], "/api/accounts", "GET"],
  ["linkSession", ["alice", "bob"], "/api/sessions", "POST",
    P({ username: "alice", add_username: "bob", add_source: "lichess" })],
  ["linkSession", ["alice", "bob", "chesscom"], "/api/sessions", "POST",
    P({ username: "alice", add_username: "bob", add_source: "chesscom" })],
  ["unlinkSource", [7, "lichess"], "/api/sessions/7/source?source=lichess", "DELETE"],
  ["createProfile", ["Alice"], "/api/profiles", "POST", P({ name: "Alice" })],
  ["renameSession", [7, "Bob"], "/api/sessions/7", "PATCH", P({ display_name: "Bob" })],
  ["games", [{ account: "me", page: 2 }], "/api/games?account=me&page=2", "GET"],
  ["gamesCount", [{ account: "me" }], "/api/games/count?account=me", "GET"],
  ["gamesStats", ["me"], "/api/games/stats?account=me", "GET"],
  ["gamesStats", ["me", "blitz"], "/api/games/stats?account=me&time_class=blitz", "GET"],
  ["analysis", [5], "/api/games/5/analysis", "GET"],
  ["analysis", [5, "me"], "/api/games/5/analysis?account=me", "GET"],
  ["visit", [5, "me"], "/api/games/5/visit?account=me", "POST"],
  ["visitAll", ["me"], "/api/games/visit-all?account=me", "POST"],
  ["navBadges", ["me"], "/api/nav/badges?account=me", "GET"],
  ["navSeen", ["me", "drills"], "/api/nav/seen", "POST",
    P({ account: "me", badge: "drills" })],
  ["repeatOffenders", ["me"], "/api/fairplay/repeat-offenders?account=me&min_games=2", "GET"],
  ["repeatOffenders", ["me", 5], "/api/fairplay/repeat-offenders?account=me&min_games=5", "GET"],
  ["fairplayFlagged", ["me"], "/api/fairplay/flagged?account=me&summary=0", "GET"],
  ["fairplayFlagged", ["me", true], "/api/fairplay/flagged?account=me&summary=1", "GET"],
  ["referencePool", [], "/api/fairplay/reference", "GET"],
  ["referenceStatus", [], "/api/fairplay/reference/status", "GET"],
  ["referenceBuild", [], "/api/fairplay/reference/build", "POST"],
  ["referenceDismiss", [], "/api/fairplay/reference/dismiss?kind=first", "POST"],
  ["referenceDismiss", ["update"], "/api/fairplay/reference/dismiss?kind=update", "POST"],
  ["referencePurge", [], "/api/fairplay/reference/purge", "POST"],
  ["subjectCheck", ["chesscom", "bob"], "/api/fairplay/subject/check", "POST",
    P({ source: "chesscom", username: "bob", limit: 20 })],
  ["subjectCancel", [3], "/api/fairplay/subject/cancel", "POST", P({ job_id: 3 })],
  ["subjectReport", ["chesscom", "bob"], "/api/fairplay/subject/report?source=chesscom&username=bob&limit=20", "GET"],
  ["favorite", [5, "me"], "/api/games/5/favorite?account=me", "POST"],
  ["unfavorite", [5, "me"], "/api/games/5/favorite?account=me", "DELETE"],
  ["refresh", ["me"], "/api/refresh", "POST", P({ username: "me", analyze: true })],
  ["refresh", ["me", false], "/api/refresh", "POST", P({ username: "me", analyze: false })],
  ["job", [9], "/api/jobs/9", "GET"],
  ["syncStatus", [], "/api/sync/status", "GET"],
  ["activityActive", [], "/api/activity/active", "GET"],
  ["overview", ["me"], "/api/dashboard/overview?account=me", "GET"],
  ["platformRatings", ["me"], "/api/dashboard/platform-ratings?account=me&refresh=false", "GET"],
  ["accuracyTrend", ["me"], "/api/dashboard/accuracy?account=me&months=0", "GET"],
  ["accuracyTrend", ["me", 6, "rapid"], "/api/dashboard/accuracy?account=me&months=6&time_class=rapid", "GET"],
  ["ratingTrend", ["me"], "/api/dashboard/rating?account=me&months=0", "GET"],
  ["ratingTrend", ["me", 3, "blitz", ["chesscom", "lichess"]],
    "/api/dashboard/rating?account=me&months=3&time_class=blitz&exclude=chesscom%2Clichess", "GET"],
  ["openings", ["me"], "/api/dashboard/openings?account=me&limit=30", "GET"],
  ["errors", ["me"], "/api/dashboard/errors?account=me", "GET"],
  ["turningPoints", ["me"], "/api/dashboard/turning-points?account=me&months=0&limit=24", "GET"],
  ["deepAnalysis", ["me"], "/api/dashboard/deep-analysis?account=me&months=0", "GET"],
  ["journey", ["me"], "/api/journey?account=me", "GET"],
  ["countries", ["me"], "/api/countries?account=me", "GET"],
  ["skillAxes", ["me"], "/api/dashboard/skill-axes?account=me", "GET"],
  ["progress", ["me"], "/api/dashboard/progress?account=me", "GET"],
  ["openingCoach", ["me"], "/api/dashboard/opening-coach?account=me&min_games=5&limit=12", "GET"],
  ["openingsLibrary", ["me"], "/api/openings?account=me", "GET"],
  ["openingDetail", ["me", "C50", "Italian Game"],
    "/api/openings/detail?account=me&eco=C50&name=Italian+Game", "GET"],
  ["openingSaveNote", ["me", "C50", "Italian", "note"],
    "/api/openings/note", "PUT",
    P({ account: "me", eco: "C50", name: "Italian", note_md: "note" })],
  ["openingExplain", ["me", "C50", "Italian"], "/api/openings/explain", "POST",
    P({ account: "me", eco: "C50", name: "Italian", regenerate: false })],
  ["book", ["me"], "/api/dashboard/book?account=me&months=0&min_games=5", "GET"],
  ["cascades", ["me"], "/api/dashboard/cascades?account=me&months=0", "GET"],
  ["ratingLeakage", ["me"], "/api/dashboard/rating-leakage?account=me&months=0", "GET"],
  ["patterns", ["me"], "/api/dashboard/patterns?account=me", "GET"],
  ["habitFit", ["me"], "/api/dashboard/habits/fit?account=me", "POST"],
  ["patternReport", ["me"], "/api/dashboard/pattern-report?account=me", "GET"],
  ["patternReportGenerate", ["me"], "/api/dashboard/pattern-report?account=me", "POST",
    P({ regenerate: false })],
  ["coach", [5], "/api/games/5/coach", "POST", P({ regenerate: false })],
  ["coachCached", [5], "/api/games/5/coach", "GET"],
  ["moments", [5], "/api/games/5/moments", "GET"],
  ["momentsGenerate", [5, true], "/api/games/5/moments", "POST", P({ regenerate: true })],
  ["chatThread", [5, "me"], "/api/games/5/chat?account=me", "GET"],
  ["chatAsk", [5, "me", "why?", 12], "/api/games/5/chat", "POST",
    P({ account: "me", question: "why?", focus_ply: 12 })],
  ["chatClear", [5, "me"], "/api/games/5/chat?account=me", "DELETE"],
  ["reportLatest", [], "/api/report/latest", "GET"],
  ["reportLatest", ["me"], "/api/report/latest?account=me", "GET"],
  ["reportGenerate", ["me"], "/api/report", "POST", P({ account: "me", days: 30 })],
  ["reportHistory", [], "/api/report/history", "GET"],
  ["reportHistory", ["me"], "/api/report/history?account=me", "GET"],
  ["drillsStats", ["me"], "/api/drills/stats?account=me", "GET"],
  ["drillsQueue", ["me"], "/api/drills/queue?account=me&limit=20", "GET"],
  ["drillsAttempt", ["me", 1, "e2e4"], "/api/drills/attempt", "POST",
    P({ account: "me", move_id: 1, uci: "e2e4", practice: false })],
  ["drillsAttempt", ["me", 1, "e2e4", true, 1234], "/api/drills/attempt", "POST",
    P({ account: "me", move_id: 1, uci: "e2e4", practice: true, solve_ms: 1234 })],
  ["drillsFocus", ["me", [{ game_id: 1, ply: 2 }]], "/api/drills/focus", "POST",
    P({ account: "me", moves: [{ game_id: 1, ply: 2 }] })],
  ["settings", [], "/api/settings", "GET"],
  ["settings", ["me"], "/api/settings?account=me", "GET"],
  ["purgeStatus", [], "/api/settings/purge", "GET"],
  ["purgeRun", [], "/api/settings/purge/run", "POST"],
  ["opponentsWatch", [], "/api/settings/opponents", "GET"],
  ["opponentsClosedReport", [], "/api/settings/opponents/report", "GET"],
  ["opponentsWatchRun", [], "/api/settings/opponents/run", "POST"],
  ["opponentsCountriesRun", [], "/api/settings/opponents/countries/run", "POST"],
  ["backups", [], "/api/settings/backups", "GET"],
  ["backupRun", [], "/api/settings/backups/run", "POST"],
  ["backupDelete", ["a b.sqlite"], "/api/settings/backups/a%20b.sqlite", "DELETE"],
  ["wipeAccountData", ["me"], "/api/accounts/data", "DELETE", P({ username: "me" })],
  ["wipeAccountData", ["me", { also_settings: true }], "/api/accounts/data", "DELETE",
    P({ username: "me", also_settings: true })],
  ["dbLocation", [], "/api/settings/db", "GET"],
  ["setDbLocation", ["p", "new"], "/api/settings/db", "POST", P({ path: "p", mode: "new" })],
  ["saveSettings", [{ language: "fr" }], "/api/settings", "POST",
    P({ settings: { language: "fr" } })],
  ["saveSettings", [{ language: "fr" }, "me"], "/api/settings?account=me", "POST",
    P({ settings: { language: "fr" } })],
  ["testSettings", [], "/api/settings/test", "POST"],
  ["testSettings", ["me"], "/api/settings/test?account=me", "POST"],
  ["llmUsage", [], "/api/llm/usage", "GET"],
  ["llmUsage", ["me"], "/api/llm/usage?account=me", "GET"],
];

describe("api endpoint contract", () => {
  test("every api method is pinned in the table above", () => {
    const covered = new Set(BODY.map(([name]) => name));
    const missing = Object.keys(api).filter((k) => !covered.has(k as keyof typeof api));
    expect(missing).toEqual([]);
  });

  test.each(BODY)("%s %j", async (name, args, url, httpMethod, body) => {
    const f = vi.fn(async () => reply({}));
    vi.stubGlobal("fetch", f);
    await (api[name] as (...a: unknown[]) => Promise<unknown>)(...args);
    expect(f).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = f.mock.calls[0] as unknown as [string, RequestInit | undefined];
    expect(calledUrl).toBe(url);
    expect(init?.method ?? "GET").toBe(httpMethod);
    if (body) {
      expect(init?.headers).toEqual({ "content-type": "application/json" });
      expect(init?.body).toBe(body);
    }
  });
});

describe("pure display helpers", () => {
  const move = (over: Partial<Move> = {}): Move => ({
    ply: 1, san: "e4", uci: "e2e4", from: "e2", to: "e4", piece: "p",
    clock_ms: null, is_capture: false, is_castle: false, promotion: null,
    label: "good", eval: { cp: 25, mate_in: null, before_fen: "8/8/8/8/8/8/8/8 w - - 0 1" },
    wc: { before: 0.5, after: 0.5, loss: 0 },
    flags: { sac: false, only: false, found_at_depth: null },
    best_line: null, explanation: [], ...over,
  });

  test("evalBar: white logistic, side-to-move POV flipped for black", () => {
    expect(evalBar(move({ eval: { cp: 0, mate_in: null, before_fen: "8 w - - 0 1" } }), true))
      .toBeCloseTo(0.5);
    const whiteEdge = evalBar(move({ eval: { cp: 300, mate_in: null, before_fen: "8 w - - 0 1" } }), true);
    const blackEdge = evalBar(move({ eval: { cp: 300, mate_in: null, before_fen: "8 b - - 0 1" } }), true);
    expect(whiteEdge).toBeGreaterThan(0.5);
    // side-to-move POV: +300 for black is an advantage for black, i.e. < 0.5 for white
    expect(blackEdge).toBeLessThan(0.5);
    // NB: evalBar is currently unused in the app and ignores `forWhite` for
    // cp evals (only the mate branch flips); we pin that white-POV result.
    expect(evalBar(move({ eval: { cp: 300, mate_in: null, before_fen: "8 b - - 0 1" } }), false))
      .toBeCloseTo(blackEdge);
  });

  test("evalBar: mate saturates for the mating side whichever side is shown", () => {
    const whiteMates = move({ eval: { cp: null, mate_in: 3, before_fen: "8 w - - 0 1" } });
    expect(evalBar(whiteMates, true)).toBe(1);
    expect(evalBar(whiteMates, false)).toBe(0);
    const blackMates = move({ eval: { cp: null, mate_in: -2, before_fen: "8 w - - 0 1" } });
    expect(evalBar(blackMates, true)).toBe(0);
    expect(evalBar(blackMates, false)).toBe(1);
  });

  test("evalText", () => {
    expect(evalText(move({ eval: { cp: 120, mate_in: null, before_fen: "" } }))).toBe("+1.2");
    expect(evalText(move({ eval: { cp: 0, mate_in: null, before_fen: "" } }))).toBe("0.0");
    expect(evalText(move({ eval: { cp: -86, mate_in: null, before_fen: "" } }))).toBe("-0.9");
    expect(evalText(move({ eval: { cp: null, mate_in: -4, before_fen: "" } }))).toBe("M4");
    expect(evalText(move({ eval: { cp: null, mate_in: null, before_fen: "" } }))).toBe("—");
  });

  test("clockText", () => {
    expect(clockText(null)).toBe("");
    expect(clockText(9500)).toBe("9.5s");
    expect(clockText(60_000)).toBe("1:00");
    expect(clockText(61_500)).toBe("1:02");
  });

  test("LABELS cover every label; LABEL_ORDER is the unique chess.com badge order", () => {
    const all = ["blunder", "mistake", "inaccuracy", "dubious", "good", "excellent", "best", "brilliant"];
    expect(Object.keys(LABELS).sort()).toEqual([...all].sort());
    for (const label of all as (keyof typeof LABELS)[]) {
      expect(LABELS[label].name.length).toBeGreaterThan(0);
      expect(LABELS[label].glyph.length).toBeGreaterThan(0);
    }
    // "dubious" is deliberately absent from the display order
    expect([...LABEL_ORDER].sort()).toEqual(all.filter((l) => l !== "dubious").sort());
    expect(new Set(LABEL_ORDER).size).toBe(LABEL_ORDER.length);
  });

  test("LABELS table-of-truth: exact names, colors, shapes, glyphs and icons", () => {
    expect(LABELS).toEqual({
      blunder:    { name: "Blunder",    bg: "#c0392b", fg: "#fff",    shape: "square",  glyph: "??", icon: "blunder" },
      mistake:    { name: "Mistake",    bg: "#e8722c", fg: "#fff",    shape: "square",  glyph: "?!", icon: "mistake" },
      inaccuracy: { name: "Inaccuracy", bg: "#e3c11c", fg: "#3b2f00", shape: "square",  glyph: "?",  icon: "inaccuracy" },
      dubious:    { name: "Dubious",    bg: "#8f6f1f", fg: "#fff",    shape: "circle",  glyph: "?",  icon: "dubious" },
      good:       { name: "Good",       bg: "#3f9d5a", fg: "#fff",    shape: "circle",  glyph: "!",  icon: "good" },
      excellent:  { name: "Excellent",  bg: "#2f8f4e", fg: "#fff",    shape: "circle",  glyph: "!",  icon: "excellent" },
      best:       { name: "Best",       bg: "#1f7a3d", fg: "#fff",    shape: "circle",  glyph: "★",  icon: "best" },
      brilliant:  { name: "Brilliant",  bg: "#149fbf", fg: "#fff",    shape: "diamond", glyph: "!!", icon: "brilliant" },
    });
    expect(LABEL_ORDER).toEqual([
      "brilliant", "best", "excellent", "good", "inaccuracy", "mistake", "blunder",
    ]);
  });
});

describe("in-flight coalescing", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  test("concurrent navBadges calls for the same account share one fetch", async () => {
    let resolve!: (r: Response) => void;
    const f = vi.fn(() => new Promise<Response>((r) => { resolve = r; }));
    vi.stubGlobal("fetch", f);
    const p1 = api.navBadges("alice");
    const p2 = api.navBadges("alice");
    expect(f).toHaveBeenCalledTimes(1);
    resolve(reply({ badges: { drills: { count: 0, new: 0 } } }));
    await expect(p1).resolves.toEqual({ badges: { drills: { count: 0, new: 0 } } });
    await expect(p2).resolves.toEqual({ badges: { drills: { count: 0, new: 0 } } });
    // after settling the next call really fetches again (no stale cache)
    const f2 = vi.fn(async () => reply({ badges: { drills: { count: 1, new: 1 } } }));
    vi.stubGlobal("fetch", f2);
    await expect(api.navBadges("alice")).resolves.toEqual({ badges: { drills: { count: 1, new: 1 } } });
    expect(f2).toHaveBeenCalledTimes(1);
  });

  test("different accounts are not coalesced", () => {
    const f = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", f);
    void api.navBadges("alice");
    void api.navBadges("bob");
    expect(f).toHaveBeenCalledTimes(2);
  });

  test("concurrent referenceStatus calls share one fetch; a failure clears the slot", async () => {
    let reject!: (e: Error) => void;
    const f = vi.fn(() => new Promise<Response>((_, rej) => { reject = rej; }));
    vi.stubGlobal("fetch", f);
    const p1 = api.referenceStatus();
    const p2 = api.referenceStatus();
    expect(f).toHaveBeenCalledTimes(1);
    reject(new Error("offline"));
    await expect(p1).rejects.toThrow("offline");
    await expect(p2).rejects.toThrow("offline");
    // the rejected promise is dropped, so a retry issues a fresh request
    const f2 = vi.fn(async () => reply({ should_prompt: false }));
    vi.stubGlobal("fetch", f2);
    await expect(api.referenceStatus()).resolves.toEqual({ should_prompt: false });
    expect(f2).toHaveBeenCalledTimes(1);
  });

  test("concurrent analysis calls for the same game share one fetch", async () => {
    let resolve!: (r: Response) => void;
    const f = vi.fn(() => new Promise<Response>((r) => { resolve = r; }));
    vi.stubGlobal("fetch", f);
    const p1 = api.analysis(42, "alice");
    const p2 = api.analysis(42, "alice");
    expect(f).toHaveBeenCalledTimes(1);
    expect(f).toHaveBeenCalledWith("/api/games/42/analysis?account=alice", undefined);
    resolve(reply({ game_id: 42 }));
    await expect(p1).resolves.toEqual({ game_id: 42 });
    await expect(p2).resolves.toEqual({ game_id: 42 });
    // settled: the next call really fetches again (no stale response cache)
    const f2 = vi.fn(async () => reply({ game_id: 42, fresh: true }));
    vi.stubGlobal("fetch", f2);
    await expect(api.analysis(42, "alice")).resolves.toEqual({ game_id: 42, fresh: true });
    expect(f2).toHaveBeenCalledTimes(1);
  });

  test("concurrent activityActive calls share one fetch; settling clears the slot", async () => {
    let resolve!: (r: Response) => void;
    const f = vi.fn(() => new Promise<Response>((r) => { resolve = r; }));
    vi.stubGlobal("fetch", f);
    const p1 = api.activityActive();
    const p2 = api.activityActive();
    expect(f).toHaveBeenCalledTimes(1);
    expect(f).toHaveBeenCalledWith("/api/activity/active", undefined);
    resolve(reply({ moments: [], jobs: [], recent: [] }));
    await expect(p1).resolves.toEqual({ moments: [], jobs: [], recent: [] });
    await expect(p2).resolves.toEqual({ moments: [], jobs: [], recent: [] });
    const f2 = vi.fn(async () => reply({ moments: [], jobs: [], recent: [] }));
    vi.stubGlobal("fetch", f2);
    await api.activityActive();
    expect(f2).toHaveBeenCalledTimes(1);
  });

  test("analysis calls for different games or accounts are not coalesced", () => {
    const f = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", f);
    void api.analysis(42, "alice");
    void api.analysis(43, "alice");
    void api.analysis(42, "bob");
    void api.analysis(42);
    expect(f).toHaveBeenCalledTimes(4);
  });
});
