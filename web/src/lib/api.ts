export type Label =
  | "blunder" | "mistake" | "inaccuracy" | "dubious"
  | "good" | "excellent" | "best" | "brilliant";

export interface MoveEval { cp: number | null; mate_in: number | null; before_fen: string }
export interface Move {
  ply: number; san: string; uci: string; from: string; to: string; piece: string;
  clock_ms: number | null; is_capture: boolean; is_castle: boolean; promotion: string | null;
  label: Label;
  eval: MoveEval;
  wc: { before: number; after: number; loss: number };
  flags: { sac: boolean; only: boolean; found_at_depth: number | null };
  position_id?: number;
  phase?: "opening" | "middlegame" | "endgame";
  best_line: string | null;
  explanation: string[];
  pattern?: [cluster_id: number, tagline: string] | null;
}
export type PhaseGrade = { plies: number; avg_wc_loss: number; grade: Label };
export interface GameDebrief {
  game_id: number; model: string; title: string | null; body_md: string;
  updated_utc: number; cached?: boolean;
}
export interface Analysis {
  game_id: number; policy: string; eval_run_id: number | null;
  my_game_no?: number | null;
  start_fen: string; moves: Move[];
  time_class: string; time_control: string | null;
  url: string | null;
  accuracy: { white: number; black: number } | null;
  lichess_accuracy: { white: number | null; black: number | null } | null;
  site_accuracy: { white: number; black: number } | null;
  source: string;
  players: Partial<Record<"white" | "black", {
    name: string | null; rating: number | null; watch_status?: string | null;
    source?: string | null; handle?: string | null; is_self?: boolean;
    country?: string | null;
  }>>;
  result: string | null; termination: string | null;
  owner_color: "white" | "black" | null;
  start_utc?: number | null; rated?: number | null; moves_ply?: number | null;
  favorited: boolean;
  label_counts: Record<"white" | "black", Partial<Record<Label, number>>>;
  phases: Record<"white" | "black", Partial<Record<"opening" | "middlegame" | "endgame", PhaseGrade>>>;
  opening: { eco: string | null; name: string | null } | null;
  debrief: GameDebrief | null;
  moments: MomentMark[];
  moment_coach: Record<number, MomentEntry>;
  moment_status: "queued" | "running" | "done" | "failed" | null;
  fair_play: FairPlay | null;
  fair_play_loose?: FairPlay | null;
  fair_play_self?: FairPlay | null;
  fair_play_self_loose?: FairPlay | null;
  fair_play_evidence?: FairPlayEvidence | null;
  fair_play_self_evidence?: FairPlayEvidence | null;
}

export type FairPlayLevel = "clear" | "watch" | "suspicious" | "highly_suspicious" | "unknown";
export interface FairPlaySignal {
  key: string; verdict: "normal" | "mild" | "strong";
  value?: number; percentile?: number; gate?: number;
  ceiling_acc?: number; ceiling_perfect?: number;
}
export interface FairPlay {
  side: "white" | "black" | null;
  level: FairPlayLevel; score: number | null;
  signals: FairPlaySignal[]; reason: string | null;
  reference: { slots: number; acc_p95: number | null; acc_p99: number | null; cv_p02: number | null;
               band: { center: number; width: number; slots: number } | null };
  caveats: string[]; game_id: number; policy: string;
}
export interface FairPlayEvidenceMove {
  ply: number;
  wc_loss: number;
  spent_ms: number | null;
  margin_cp: number | null;
  perfect: boolean;
  fast_perfect: boolean;
  maia_match: boolean;
  in_top3: boolean;
  maia_top1: string | null;
}
export interface FairPlayEvidence {
  side: "white" | "black" | null;
  moves: FairPlayEvidenceMove[];
  burst_spans: { from_ply: number; to_ply: number; length: number }[];
}

export interface RepeatOffender {
  source: string;
  username: string;
  rating: number | null;
  flagged: number;
  games: number;
  worst_level: FairPlayLevel;
  game_ids: number[];
}

export interface FairPlayFlaggedGame {
  game_id: number; my_game_no?: number | null;
  source: string; date: number | null;
  opponent: string | null; rating: number | null;
  level: FairPlayLevel; level_loose: FairPlayLevel;
  dual: { strict: FairPlay; loose: FairPlay };
}
export interface FairPlayFlaggedCounts {
  clear: number; watch: number; suspicious: number;
  highly_suspicious: number; unknown: number;
}
export interface ReferenceBand {
  lo: number; hi: number | null; slots: number; reference_slots: number;
}
export interface ReferencePool {
  games: number; reference_games: number;
  slots: number; reference_slots: number;
  bands: ReferenceBand[];
}
export interface ReferenceActiveJob {
  job_id: number; status: string; cursor: string | null;
}
export interface ReferenceStatus {
  pool: ReferencePool;
  target_per_band: number;
  per_band: number | null;
  month: string | null;
  built_utc: number | null;
  age_days: number | null;
  stale: boolean;
  incomplete: boolean;
  should_prompt: boolean;
  should_update: boolean;
  prompt_dismissed: boolean;
  update_prompt_key: string;
  active_job: ReferenceActiveJob | null;
}
export interface ReferenceBuildStart {
  job_id: number; status: string; reused: boolean;
}
export interface FairPlaySelfCheck {
  slots: number;
  judgeable: number;
  unknown: number;
  clear: number;
  non_clear: number;
  watch: number;
  suspicious: number;
  highly_suspicious: number;
  share: number;
}
export interface FairPlayFlagged {
  counts: FairPlayFlaggedCounts;
  self_counts?: FairPlayFlaggedCounts;
  flagged: FairPlayFlaggedGame[];
  reference_slots: number;
  reference: ReferencePool;
  reference_self_check?: FairPlaySelfCheck | null;
}

// ------------------------------------------------- fair-play subject check

export type SubjectVerdict = "clear" | "watch" | "elevated" | "strong"
  | "insufficient_data";
export interface SubjectCheckStart {
  job_id: number; status: string;
  reused?: boolean; replaced?: number | null;
}
export interface SubjectGame {
  game_id: number; color: "white" | "black"; time_class: string;
  start_utc: number | null; rating: number | null;
  qual_moves: number; analyzed: boolean;
  level: FairPlayLevel | null; points: number | null;
  signals: FairPlaySignal[];
  midgame_acc: number | null; perfect_rate: number | null;
}
export interface SubjectReport {
  source: string; username: string; policy: string;
  rating: number | null; requested: number;
  games_found: number; games_analyzed: number;
  decisions: number; min_decisions: number; enough_data: boolean;
  flagged: number; expected_by_chance: number;
  flag_rate: number; base_rate: number; judged_slots: number;
  verdict: SubjectVerdict;
  band: { center: number; width: number; slots: number } | null;
  pooled: Record<string, number | string | null> | null;
  standout_cut: { acc: number | null; perfect: number | null };
  standouts: { game_id: number; midgame_acc: number | null;
               perfect_rate: number | null }[];
  consistency: { stddev_acc: number; games: number;
                 min_acc: number; max_acc: number } | null;
  caveats: string[];
  per_game: SubjectGame[];
}

export type MomentKind = "blunder" | "brilliant" | "missed_win" | "mistake";
export interface MomentMark { ply: number; kind: MomentKind; merged?: number[]; }
export interface MomentEntry {
  ply: number; title: string | null; body_md: string;
  model: string; updated_utc: number;
}
export interface MomentsResponse {
  game_id: number; moments: Record<number, MomentEntry>;
  status: "queued" | "running" | "done" | "failed" | null; error: string | null;
}
export interface ChatTurn {
  id: number; role: "user" | "coach"; content: string;
  focus_ply: number | null; created_utc: number;
}
export interface GameRow {
  id: number; my_game_no?: number | null;
  source: string; source_game_id: string; rules: string;
  time_class: string; time_control: string | null; start_utc: number | null;
  end_utc: number | null; result: string; plies: number | null; rated: number | null;
  termination: string | null; white_rating: number | null; black_rating: number | null;
  white: string | null; black: string | null; analyzed: number;
  opening_eco: string | null; opening_name: string | null;
  my_color: "white" | "black" | null; accuracy: number | null;
  lichess_accuracy?: number | null;
  blunders: number | null; mistakes: number | null;
  debriefed: number; moments: number;
  last_opened_utc?: number | null;
  favorited?: number;
  fair_play_level: FairPlayLevel | null;
  fair_play_level_loose?: FairPlayLevel | null;
  opponent_watch_status?: string | null;
  opp_country?: string | null;
}

export interface GamesStats {
  games: number; wins: number; draws: number; losses: number;
  chesscom_games: number; lichess_games: number;
  score_pct: number | null; avg_accuracy: number | null;
  avg_lichess_accuracy: number | null;
  errors_per_game: number | null;
}

export interface Overview {
  account: string; policy: string;
  games: number; wins: number; draws: number; losses: number; score_pct: number;
  accuracy: Record<string, number>; plies: Record<string, number>;
  lichess_accuracy?: Record<string, number>;
  big_errors_per_game: number;
  label_counts: Record<string, number>;
}
export interface PlatformRating {
  source: string; username: string;
  time_class: string; rating: number; best: number | null;
  games: number; fetched_utc: number; stale: boolean;
}
export interface TrendPoint {
  game_id: number; start_utc: number; time_class: string; color: string;
  source: string;
  rating: number | null; accuracy: number; posted_accuracy: number | null;
  plies: number;
  lichess_accuracy: number | null;
  blunders: number; mistakes: number;
  result: "win" | "draw" | "loss";
}
export interface RatingPoint {
  game_id: number; start_utc: number; time_class: string; color: string;
  result: "win" | "draw" | "loss";
  my_rating: number | null; opp_rating: number | null;
  accuracy: number; plies: number; running_elo: number | null;
}
export interface RatingEstimate {
  n: number; score_pct: number; ml_elo: number | null;
  ci95: [number, number] | null; final_running_elo: number | null;
}
export interface RatingTrend {
  points: RatingPoint[];
  estimates: Record<string, RatingEstimate>;
  peaks: Record<string, { rating: number; start_utc: number }>;
  accuracy_fit: {
    n: number; slope?: number; intercept?: number; r2?: number;
    field_avg_accuracy?: number; my_avg_accuracy?: number; implied_elo?: number;
    near_field?: { n: number; avg_rating: number; avg_accuracy: number };
  };
}
export interface RepRow {
  eco: string; name: string; games: number; as_white: number; as_black: number;
  wins: number; draws: number; losses: number; score_pct: number;
  accuracy: number; lichess_accuracy: number | null;
  avg_wc_loss: number; errors_per_game: number;
  avg_deviation_ply: number | null;
}
export interface ErrorProfile {
  by_phase: { phase: string; label: string; n: number }[];
  by_time_class: { time_class: string; label: string; n: number }[];
  by_clock: { bucket: string; plies: number; avg_wc_loss: number; error_rate: number }[];
  by_game_stage: { start_ply: number; plies: number; avg_wc_loss: number; big_errors: number }[];
}
export interface TurningPoint {
  game_id: number; start_utc: number; time_class: string; result: string;
  color: "white" | "black"; ply: number; san: string; piece: string;
  label: Label; kind: "blunder" | "mistake" | "missed_win";
  wc_before: number; wc_after: number; wc_loss_pct: number; sac: boolean;
  eco: string | null; opening: string | null; move_no: number;
}
export interface SkillAxis {
  key: string; name: string; hint: string; higher_better: boolean;
  avg: number; best: number; worst: number; games: number;
}
export interface SkillAxes {
  games: number; axes: SkillAxis[];
  history: ({ month: string; games: number } & Partial<Record<string, number | null>>)[];
}
export interface HabitCluster {
  cluster_id: number; k: number; positions: number; moves: number;
  big: number; big_rate: number; accuracy: number | null; damage: number;
  labels: Record<string, number>;
  tagline: string;
  samples: { fen: string; san: string; label: Label; game_id: number;
             my_game_no?: number | null; ply: number }[];
}
export interface PatternsSummary {
  fit_utc: number | null; latest_game_utc: number | null; missing_games: number;
  moves: number; big: number; big_rate: number; accuracy: number | null;
  damage: number; types: number; positions: number; clustered_moves: number;
  embed_url_set: boolean; embed_error: string | null;
}
export interface PatternsOverview { clusters: HabitCluster[]; summary: PatternsSummary; }
export interface PatternReport {
  player_id: number; model: string; title: string | null; body_md: string;
  fit_utc: number; updated_utc: number; stale: boolean; cached?: boolean;
}

export interface MaterialDrop {
  game_id: number; ply: number; move_no: number; san: string;
  phase: string; drop: number; label: Label;
}
export interface EngineBest {
  engine_best_uci?: string; engine_best_san?: string; engine_line?: string;
}
export interface WorstError {
  game_id: number; ply: number; move_no: number; label: Label;
  played_san: string; wc_loss: number; engine_best: EngineBest | null;
}
export interface FormWindow {
  days: number; from_utc: number; to_utc: number;
  games: number; analyzed_games: number; plies: number;
  accuracy: number | null; errors_per_game: number | null; score_pct: number | null;
}
export interface Journey {
  games: number;
  daily_games: number;
  time: { total_ms: number; games_timed: number; excluded_long: number;
          max_span_hours: number };
  record: { wins: number; draws: number; losses: number; unknown: number;
            win_rate: number | null };
  streaks: { best_win: number; worst_loss: number };
  journey: { first_utc: number | null; last_utc: number | null;
             months: number | null };
  peak_rating: number | null;
  openings: { eco: string; name: string; games: number }[];
  active: { weekday: string | null; hour_utc: number | null };
  flavor: { moves: number; captures: number; checks: number;
            castles: number; promotions: number };
}

export interface DeepAnalysis {
  account: string; policy: string;
  window: { months: number; time_class: string | null };
  material: {
    policy: string; games: number; plies: number;
    by_phase: { phase: string; plies: number; avg_balance: number;
                ahead_pct: number; down_pct: number }[];
    avg_closing_balance: number | null; material_losses: number;
    worst_drops: MaterialDrop[];
  };
  eval_curve: {
    policy: string; games: number; plies: number;
    avg_wc: number | null; volatility: number | null;
    big_swings: number; big_swings_per_game: number | null;
    clear_pct: number | null; balanced_pct: number | null;
    chokes: number; chokes_per_loss: number | null;
    comebacks: number; comebacks_per_win: number | null;
  };
  alternatives: {
    policy: string; moves: number;
    engine_top_rate: number | null; forced_pct: number | null;
    alt_gap_avg_cp: number | null;
    label_counts: Record<string, number>;
    error_cost: Record<string, { count: number; avg_wc_loss: number }>;
    worst_errors: WorstError[];
  };
  form: {
    anchor: number; windows: FormWindow[];
    trend: { games: number; slope_per_30d: number | null; direction: string };
  };
  context: {
    overview: Overview;
    turning_points: TurningPoint[];
    error_shape: {
      by_phase: { phase: string; label: string; n: number }[];
      by_clock: { bucket: string; plies: number; error_rate: number | null }[];
    };
    top_openings: RepRow[];
  };
}

export type DrillVerdict =
  | "best" | "excellent" | "good" | "inaccuracy" | "mistake" | "blunder";
export interface DrillItem {
  move_id: number; game_id: number; my_game_no?: number | null; ply: number;
  before_fen: string; color: "white" | "black";
  played_san: string; label: Extract<Label, "blunder" | "mistake">;
  wc_loss: number; best_uci: string; engine_line: string | null; eco: string | null; opening: string | null;
  lapses: number; successes: number;
  found_at_depth: number | null;
  prev_uci: string | null;   // opponent's move that set up this position
  due_in_min: number | null; scheduled: boolean;
  priority: boolean;    // "drill this pattern" boost: dealt first
}
export interface DrillQueue { items: DrillItem[] }
export interface StreakDay { day: string; drills: number; hits: number;
  solve_avg_ms?: number | null; }
export interface DrillStats {
  candidates: number; fresh: number; due: number;
  mastered: number; hits: number; misses: number;
  depth1: number;
  streak: number; longest_streak: number;
  today_drills: number; today_hits: number;
  days_active: number; history: StreakDay[];
  solve_ms: number; solve_n: number;
  today_solve_avg_ms: number | null;
}
export type NavBadgeKey = "drills" | "opponents" | "fairplay";
export interface NavBadgeState { count: number; new: number }
export interface NavBadgesResponse {
  badges: Record<NavBadgeKey, NavBadgeState>;
}
export interface DrillAttemptResult {
  move_id: number; verdict: DrillVerdict; wc_loss: number;
  best_uci: string; best_san: string; user_uci: string; after_fen: string;
  hit: boolean; interval_min: number;
  solve_ms: number | null;
  climb: number | null;   // rungs gained on the graded climb (hit only)
}

export interface SyncStatus {
  job_id: number; status: "queued" | "running" | "complete" | "failed" | "cancelled";
  auto: boolean; synced_utc: number | null;
  new_games: number | null; error: string | null;
}

/** One coach moment generation in flight (GET /activity/active). */
export interface ActivityMoment {
  kind: "coach_moments";
  game_id: number;
  my_game_no: number | null;
  status: "queued" | "running";
  done: number | null;
  total: number | null;
  requested_utc: number;
  updated_utc: number;
}

/** One tracked background job in flight (habit_fit, subject_check,
 * opponent_sweep, country_sweep). */
export interface ActivityJob {
  kind: "habit_fit" | "subject_check" | "opponent_sweep" | "country_sweep";
  job_id: number;
  status: "queued" | "running";
  params: Record<string, unknown>;
  cursor: Record<string, unknown>;
  started_utc: number | null;
}

/** One finished event for the activity bell menu. */
export interface ActivityRecent {
  kind: "coach_moments" | "habit_fit" | "subject_check"
    | "opponent_sweep" | "country_sweep" | "fetch" | "reference_build";
  status: "complete" | "failed" | "cancelled";
  at: number | null;
  error: string | null;
  job_id?: number;
  game_id?: number;
  my_game_no?: number | null;
  params?: Record<string, unknown>;
}

export interface ActivityResponse {
  moments: ActivityMoment[];
  jobs: ActivityJob[];
  recent: ActivityRecent[];
}

export interface ProgressWindow {
  from_utc: number; to_utc: number; games: number; analyzed_games: number;
  plies: number; accuracy: number | null; lichess_accuracy: number | null;
  errors_per_game: number | null; depth1_per_game: number | null;
  score_pct: number | null;
}
export interface Progress {
  current: ProgressWindow | null; previous: ProgressWindow | null;
  delta: Record<string, number | null> | null;
}
export interface Cascades {
  policy: string; after_error_rate: number | null; after_clean_rate: number | null;
  ratio: number | null; error_moves: number; clean_moves: number;
}
export interface LeakBand {
  band: string; games: number; score_pct: number;
  expected_pct: number; delta: number;
}
export interface RatingLeakage { bands: LeakBand[]; rated_games: number }
export interface OpeningCoachRepeat {
  ply: number; san: string; from_sq: string; to_sq: string;
  best_san: string; best_uci: string; count: number; avg_wc_loss: number;
  // detail fields (present on the dashboard coach + opening detail; the
  // openings list only fills them for the first few lines)
  before_fen?: string | null;
  label?: Label | null;
  wc_before?: number | null;
  wc_after?: number | null;
  wc_loss?: number | null;
  clock_ms?: number | null;
  time_class?: string | null;
  best_line?: string | null;
  example_game_id?: number | null;
  example_game_no?: number | null;
  example_start_utc?: number | null;
  sequence?: { ply: number; san: string; fen?: string }[];
}
export interface OpeningCoachLine {
  eco: string; name: string; games: number; wrong_games: number;
  wrong_pct: number; avg_first_error_ply: number | null;
  repeat: OpeningCoachRepeat | null;
}
export interface OpeningCoach {
  policy: string; min_games: number; lines: OpeningCoachLine[];
}
export interface OpeningListLine {
  eco: string; name: string; games: number;
  wins: number; draws: number; losses: number;
  score_pct: number; last_utc: number | null;
  wrong_pct: number | null; wrong_games: number | null;
  avg_first_error_ply: number | null;
  repeat: OpeningCoachRepeat | null;
  has_note: boolean; note_updated_utc: number | null;
  has_explanation: boolean; explanation_updated_utc: number | null;
}
export interface OpeningList {
  policy: string; count: number; lines: OpeningListLine[];
}
export interface OpeningBookMove { ply: number; san: string; fen: string }
export interface OpeningBook {
  pgn: string; start_fen: string; moves: OpeningBookMove[];
}
export interface OpeningGameRow {
  game_id: number; start_utc: number | null;
  result: string | null; result_pov: "win" | "loss" | "draw" | null;
  my_color: "white" | "black"; my_rating: number | null;
  opponent: string | null; opponent_rating: number | null;
  time_class: string; termination: string | null;
}
export interface OpeningDoc {
  note_md: string | null; note_updated_utc: number | null;
  explanation_md: string | null; explanation_model: string | null;
  explanation_lang: string | null; explanation_utc: number | null;
}
export interface OpeningDetail {
  eco: string; name: string; policy: string;
  games: number; wins: number; draws: number; losses: number;
  score_pct: number; last_utc: number | null;
  wrong_games: number | null; wrong_pct: number | null;
  avg_first_error_ply: number | null;
  repeat: OpeningCoachRepeat | null;
  book: OpeningBook | null;
  games_list: OpeningGameRow[];
  doc: OpeningDoc;
}
export interface OpeningExplainResponse {
  eco: string; name: string; body_md: string; model: string;
  updated_utc: number; cached?: boolean;
}
export interface BookMove {
  ply: number; san: string; kind: "book" | "fix";
  rec_san: string; follows: number; played: number; of: number;
  all_of: number; all_err: number;   // cross-opening counts behind a fix
}
export interface BookLine {
  eco: string; name: string; color: "white" | "black"; games: number;
  compliance_pct: number | null; fixes: number; moves: BookMove[];
}
export interface OpeningBook {
  policy: string; horizon_ply: number; min_games: number; lines: BookLine[];
}

/** An API failure carrying the HTTP status, so callers can tell a gone
 *  resource (404) from a transient network/poll failure. */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

// Collapse identical in-flight requests into one network call. React
// StrictMode double-mounts effects in dev and several components read the
// same status endpoint; either way the pending promise satisfies every
// caller and is dropped as soon as it settles (no stale-response cache).
const inFlight = new Map<string, Promise<unknown>>();
const shared = <T,>(key: string, run: () => Promise<T>): Promise<T> => {
  const hit = inFlight.get(key);
  if (hit) return hit as Promise<T>;
  const p = run().finally(() => { inFlight.delete(key); });
  inFlight.set(key, p);
  return p;
};

const j = async <T,>(url: string, init?: RequestInit): Promise<T> => {
  const r = await fetch(url, init);
  if (!r.ok) {
    const text = await r.text();
    // FastAPI errors carry {"detail": "..."} — surface the sentence, never
    // the raw JSON body (fall back to the status text for non-JSON replies)
    let message = text || r.statusText;
    try {
      const body = JSON.parse(text);
      if (body && typeof body.detail === "string") message = body.detail;
    } catch { /* not JSON: keep the raw text */ }
    throw new ApiError(message, r.status);
  }
  return r.json();
};

export interface DbLocation {
  path: string;
  size_bytes: number | null;
  opened_as: string;
  redirected: boolean;
}
export interface DbMoveResult {
  path: string;
  mode: string;
  games: number;
  previous_path: string;
  note: string;
}

export interface Blunder {
  game: number;
  ply: number;
  san: string;
  label: string;
  wc_loss_pct: number | null;
  engine_best_san: string | null;
}

export interface Report {
  id: number;
  period_start_utc: number;
  period_end_utc: number;
  model: string;
  title?: string | null;
  report_md: string;
  created_utc: number;
  top_blunders?: Blunder[];
}

export interface HistoryItem {
  id: number;
  period_start_utc: number;
  period_end_utc: number;
  model: string;
  title?: string | null;
  created_utc: number;
  games: number | null;
  win_rate: number | null;
  rating: number | null;
  accuracy: number | null;
  blunders: number | null;
  focus: string | null;
  report_md: string;
  top_blunders?: Blunder[];
}

export interface LlmSettings {
  llm_url: string; llm_model: string; api_key: string;
  api_format: "openai" | "ollama";
  temperature: number; max_tokens: number; timeout: number;
  embed_url: string; embed_model: string;
  auto_sync_enabled: boolean; auto_sync_interval_hours: number;
  auto_coach_last_n: number;
  purge_enabled: boolean; purge_older_than_days: number;
  purge_embeddings_enabled: boolean;
  opponent_watch_enabled: boolean; opponent_watch_interval_hours: number;
  backup_enabled: boolean; backup_interval_hours: number; backup_keep: number;
  language: "en" | "fr";
  llm_prices: Record<string, LlmPrice>;
}

export interface LlmPrice {
  input: number; input_cached: number; output: number; peak_multiplier: number;
}
export interface LlmUsageBucket {
  calls: number; prompt_tokens: number; completion_tokens: number;
  reasoning_tokens: number; cost_usd: number;
}
export interface LlmUsageSummary {
  currency: string; model: string;
  price: LlmPrice | null;
  prices: Record<string, LlmPrice>;
  default_prices: Record<string, LlmPrice>;
  peak_utc_hours: [number, number][];
  windows: {
    today: LlmUsageBucket; week: LlmUsageBucket;
    month: LlmUsageBucket; all: LlmUsageBucket;
  };
  by_purpose: (LlmUsageBucket & { purpose: string })[];
}

export type Lang = "en" | "fr";
export interface PurgeStatus {
  days: number; enabled: boolean; embeddings_enabled: boolean;
  last_run_utc: number | null;
  games_due: number; embed_positions_due: number;
  stale_vectors_due: number;
}
export interface PurgeResult {
  games: number; positions?: number; stale_vectors?: number;
  cutoff?: number; freed_bytes?: number;
  vacuum_error?: string;
}
export interface OpponentWatchStatus {
  enabled: boolean; interval_hours: number;
  last_sweep_utc: number | null;
  last_job: { id: number; status: string; result: Record<string, unknown> | null } | null;
  n: number; open: number; closed: number; gone: number; unknown: number;
  countries_known?: number; countries_unchecked?: number; opponents_total?: number;
}
export interface CountryStat {
  code: string; games: number; opponents: number;
  wins: number; losses: number; draws: number;
}
export interface CountriesSummary {
  countries: CountryStat[]; total_countries: number;
  known_games: number; unknown_games: number; unknown_opponents: number;
}
export interface ClosedGame {
  game_id: number; start_utc: number | null; time_class: string | null;
  rated: number | null; result: "win" | "loss" | "draw"; url: string | null;
}
export interface ClosedAccount {
  source: string; username: string; status: "closed" | "gone";
  status_detail: string | null; last_status_utc: number | null;
  last_checked_utc: number | null; country?: string | null;
  games: ClosedGame[]; win: number; loss: number; draw: number;
}
export interface OpponentClosedReport {
  accounts: ClosedAccount[]; n_games: number;
}
export interface BackupFile {
  name: string; utc: number; bytes: number; games: number | null;
}
export interface BackupRunResult {
  name: string; utc: number; bytes: number; games: number; pruned: string[];
}
export interface SettingsResponse {
  settings: LlmSettings; defaults: LlmSettings; env: Partial<LlmSettings>;
  account_keys?: string[] | null;
}
export interface SettingsTestResult {
  model: string; llm_url: string; ok: boolean; ms?: number; error?: string;
  embeddings_ok: boolean | null; embeddings_error?: string;
}

export interface Account {
  self_player_id: number;
  username: string | null;   // canonical handle — null until a handle is linked
  display_name: string;      // profile name — the entity identity (never null)
  chesscom_username: string | null;
  lichess_username: string | null;
  games: number; chesscom_games: number; lichess_games: number;
  last_utc: number | null;
}

export const api = {
  accounts: () => j<Account[]>("/api/accounts"),
  linkSession: (username: string, addUsername: string, addSource = "lichess") =>
    j<{ self_player_id: number; names: Record<string, string> }>(
      "/api/sessions", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, add_username: addUsername,
                               add_source: addSource }),
      }),
  unlinkSource: (selfPlayerId: number, source: string) =>
    j<{ ok: boolean }>(`/api/sessions/${selfPlayerId}/source?${new URLSearchParams({ source })}`,
      { method: "DELETE" }),
  createProfile: (name: string) =>
    j<{ self_player_id: number; display_name: string;
        names: Record<string, string> }>("/api/profiles", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    }),
  renameSession: (selfPlayerId: number, displayName: string) =>
    j<{ self_player_id: number; display_name: string }>(
      `/api/sessions/${selfPlayerId}`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ display_name: displayName }),
      }),
  games: (p: Record<string, string | number>) =>
    j<GameRow[]>(`/api/games?${new URLSearchParams(
      Object.entries(p).map(([k, v]) => [k, String(v)]))}`),
  gamesCount: (p: Record<string, string | number>) =>
    j<{ count: number; filtered: number; unseen: number; faved: number }>(
      `/api/games/count?${new URLSearchParams(
        Object.entries(p).map(([k, v]) => [k, String(v)]))}`),
  gamesStats: (account: string, timeClass?: string) =>
    j<GamesStats>(`/api/games/stats?${new URLSearchParams({
      account, ...(timeClass ? { time_class: timeClass } : {}) })}`),
  analysis: (id: number, account?: string) =>
    shared(`analysis:${id}:${account ?? ""}`, () =>
      j<Analysis>(`/api/games/${id}/analysis${account ? `?account=${encodeURIComponent(account)}` : ""}`)),
  visit: (id: number, account: string) =>
    j<{ ok: boolean }>(`/api/games/${id}/visit?account=${encodeURIComponent(account)}`,
      { method: "POST" }),
  visitAll: (account: string) =>
    j<{ ok: boolean; marked: number }>(`/api/games/visit-all?account=${encodeURIComponent(account)}`,
      { method: "POST" }),
  navBadges: (account: string) =>
    shared(`nav-badges:${account}`,
      () => j<NavBadgesResponse>(
        `/api/nav/badges?account=${encodeURIComponent(account)}`)),
  navSeen: (account: string, badge: NavBadgeKey) =>
    j<{ badge: NavBadgeKey; count: number; new: number }>("/api/nav/seen", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ account, badge }),
    }),
  repeatOffenders: (account: string, minGames = 2) =>
    j<{ offenders: RepeatOffender[]; min_games: number }>(
      `/api/fairplay/repeat-offenders?${new URLSearchParams(
        { account, min_games: String(minGames) })}`),
  fairplayFlagged: (account: string, summary = false) =>
    j<FairPlayFlagged>(
      `/api/fairplay/flagged?${new URLSearchParams(
        { account, summary: summary ? "1" : "0" })}`),
  referencePool: () => j<ReferencePool>("/api/fairplay/reference"),
  referenceStatus: () =>
    shared("reference-status", () => j<ReferenceStatus>("/api/fairplay/reference/status")),
  referenceBuild: () =>
    j<ReferenceBuildStart>("/api/fairplay/reference/build", { method: "POST" }),
  referenceDismiss: (kind: "first" | "update" = "first") =>
    j<ReferenceStatus>(`/api/fairplay/reference/dismiss?kind=${kind}`,
      { method: "POST" }),
  referencePurge: () =>
    j<{ games: number; moves: number; positions: number;
        evaluations: number; payloads: number }>(
      "/api/fairplay/reference/purge", { method: "POST" }),
  subjectCheck: (source: string, username: string, limit = 20) =>
    j<SubjectCheckStart>("/api/fairplay/subject/check", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ source, username, limit }),
    }),
  subjectCancel: (jobId: number) =>
    j<{ job_id: number; status: string; cancel_requested: boolean }>(
      "/api/fairplay/subject/cancel", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ job_id: jobId }),
      }),
  subjectReport: (source: string, username: string, limit = 20) =>
    j<SubjectReport>(`/api/fairplay/subject/report?${new URLSearchParams(
      { source, username, limit: String(limit) })}`),
  favorite: (id: number, account: string) =>
    j<{ ok: boolean }>(`/api/games/${id}/favorite?account=${encodeURIComponent(account)}`,
      { method: "POST" }),
  unfavorite: (id: number, account: string) =>
    j<{ ok: boolean }>(`/api/games/${id}/favorite?account=${encodeURIComponent(account)}`,
      { method: "DELETE" }),
  refresh: (username: string, analyze = true) =>
    j<{ job_id: number }>("/api/refresh", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, analyze }),
    }),
  job: (id: number) => j<{ status: string; error: string | null; cursor: string | null }>(
    `/api/jobs/${id}`),
  syncStatus: () => j<SyncStatus | null>("/api/sync/status"),
  activityActive: () =>
    shared("activity-active", () => j<ActivityResponse>("/api/activity/active")),
  overview: (account: string) =>
    j<Overview>(`/api/dashboard/overview?account=${encodeURIComponent(account)}`),
  platformRatings: (account: string, refresh = false) =>
    j<PlatformRating[]>(`/api/dashboard/platform-ratings?${new URLSearchParams({
      account, refresh: String(refresh) })}`),
  accuracyTrend: (account: string, months = 0, timeClass?: string) =>
    j<TrendPoint[]>(`/api/dashboard/accuracy?${new URLSearchParams({
      account, months: String(months), ...(timeClass ? { time_class: timeClass } : {}) })}`),
  ratingTrend: (account: string, months = 0, timeClass?: string, exclude?: string[]) =>
    j<RatingTrend>(`/api/dashboard/rating?${new URLSearchParams({
      account, months: String(months), ...(timeClass ? { time_class: timeClass } : {}),
      ...(exclude?.length ? { exclude: exclude.join(",") } : {}) })}`),
  openings: (account: string, limit = 30) =>
    j<RepRow[]>(`/api/dashboard/openings?account=${encodeURIComponent(account)}&limit=${limit}`),
  errors: (account: string) =>
    j<ErrorProfile>(`/api/dashboard/errors?account=${encodeURIComponent(account)}`),
  turningPoints: (account: string, months = 0, timeClass?: string, limit = 24) =>
    j<TurningPoint[]>(`/api/dashboard/turning-points?${new URLSearchParams({
      account, months: String(months), limit: String(limit),
      ...(timeClass ? { time_class: timeClass } : {}) })}`),
  deepAnalysis: (account: string, months = 0, timeClass?: string) =>
    j<DeepAnalysis>(`/api/dashboard/deep-analysis?${new URLSearchParams({
      account, months: String(months),
      ...(timeClass ? { time_class: timeClass } : {}) })}`),
  journey: (account: string) =>
    j<Journey>(`/api/journey?${new URLSearchParams({ account })}`),
  countries: (account: string) =>
    j<CountriesSummary>(`/api/countries?${new URLSearchParams({ account })}`),
  skillAxes: (account: string) =>
    j<SkillAxes>(`/api/dashboard/skill-axes?account=${encodeURIComponent(account)}`),
  progress: (account: string, timeClass?: string) =>
    j<Progress>(`/api/dashboard/progress?${new URLSearchParams({
      account, ...(timeClass ? { time_class: timeClass } : {}) })}`),
  openingCoach: (account: string, minGames = 5, limit = 12) =>
    j<OpeningCoach>(`/api/dashboard/opening-coach?${new URLSearchParams({
      account, min_games: String(minGames), limit: String(limit) })}`),
  openingsLibrary: (account: string) =>
    j<OpeningList>(`/api/openings?${new URLSearchParams({ account })}`),
  openingDetail: (account: string, eco: string, name: string) =>
    j<OpeningDetail>(`/api/openings/detail?${new URLSearchParams({ account, eco, name })}`),
  openingSaveNote: (account: string, eco: string, name: string, noteMd: string) =>
    j<{ eco: string; name: string; note_md: string | null; note_updated_utc: number }>(
      "/api/openings/note", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ account, eco, name, note_md: noteMd }),
      }),
  openingExplain: (account: string, eco: string, name: string, regenerate = false) =>
    j<OpeningExplainResponse>("/api/openings/explain", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ account, eco, name, regenerate }),
    }),
  book: (account: string, months = 0, minGames = 5, timeClass?: string) =>
    j<OpeningBook>(`/api/dashboard/book?${new URLSearchParams({
      account, months: String(months), min_games: String(minGames),
      ...(timeClass ? { time_class: timeClass } : {}) })}`),
  cascades: (account: string, months = 0, timeClass?: string) =>
    j<Cascades>(`/api/dashboard/cascades?${new URLSearchParams({
      account, months: String(months),
      ...(timeClass ? { time_class: timeClass } : {}) })}`),
  ratingLeakage: (account: string, months = 0, timeClass?: string) =>
    j<RatingLeakage>(`/api/dashboard/rating-leakage?${new URLSearchParams({
      account, months: String(months),
      ...(timeClass ? { time_class: timeClass } : {}) })}`),
  patterns: (account: string) =>
    j<PatternsOverview>(`/api/dashboard/patterns?account=${encodeURIComponent(account)}`),
  habitFit: (account: string) =>
    j<{ job_id: number; status: string; reused?: boolean }>(
      `/api/dashboard/habits/fit?account=${encodeURIComponent(account)}`,
      { method: "POST" }),
  patternReport: (account: string) =>
    j<PatternReport | null>(`/api/dashboard/pattern-report?account=${encodeURIComponent(account)}`),
  patternReportGenerate: (account: string, regenerate = false) =>
    j<PatternReport>(`/api/dashboard/pattern-report?account=${encodeURIComponent(account)}`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ regenerate }),
    }),
  coach: (id: number, regenerate = false) =>
    j<GameDebrief>(`/api/games/${id}/coach`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ regenerate }),
    }),
  coachCached: (id: number) => j<GameDebrief | null>(`/api/games/${id}/coach`),
  moments: (id: number) => j<MomentsResponse>(`/api/games/${id}/moments`),
  momentsGenerate: (id: number, regenerate = false) =>
    j<{ game_id: number; status: string }>(`/api/games/${id}/moments`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ regenerate }),
    }),
  chatThread: (id: number, account: string) =>
    j<{ game_id: number; messages: ChatTurn[] }>(
      `/api/games/${id}/chat?${new URLSearchParams({ account })}`),
  chatAsk: (id: number, account: string, question: string, focusPly: number | null) =>
    j<{ game_id: number; reply: string; focus_ply: number | null; model: string }>(
      `/api/games/${id}/chat`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ account, question, focus_ply: focusPly }),
      }),
  chatClear: (id: number, account: string) =>
    j<{ ok: boolean }>(`/api/games/${id}/chat?${new URLSearchParams({ account })}`,
      { method: "DELETE" }),
  reportLatest: (account?: string) =>
    j<Report | null>(`/api/report/latest${account ? `?account=${encodeURIComponent(account)}` : ""}`),
  reportGenerate: (account: string, days = 30) =>
    j<Report>("/api/report", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ account, days }),
    }),
  reportHistory: (account?: string) =>
    j<HistoryItem[]>(`/api/report/history${account ? `?account=${encodeURIComponent(account)}` : ""}`),
  drillsStats: (account: string) =>
    j<DrillStats>(`/api/drills/stats?account=${encodeURIComponent(account)}`),
  drillsQueue: (account: string, limit = 20) =>
    j<DrillQueue>(`/api/drills/queue?account=${encodeURIComponent(account)}&limit=${limit}`),
  drillsAttempt: (account: string, moveId: number, uci: string, practice = false,
                  solveMs?: number) =>
    j<DrillAttemptResult>("/api/drills/attempt", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ account, move_id: moveId, uci, practice,
        ...(solveMs != null ? { solve_ms: solveMs } : {}) }),
    }),
  drillsFocus: (account: string, moves: { game_id: number; ply: number }[]) =>
    j<{ boosted: number; skipped: number }>("/api/drills/focus", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ account, moves }),
    }),
  settings: (account?: string) =>
    j<SettingsResponse>(`/api/settings${account ? `?account=${encodeURIComponent(account)}` : ""}`),
  purgeStatus: () => j<PurgeStatus>("/api/settings/purge"),
  purgeRun: () => j<PurgeResult>("/api/settings/purge/run", { method: "POST" }),
  opponentsWatch: () => j<OpponentWatchStatus>("/api/settings/opponents"),
  opponentsClosedReport: () =>
    j<OpponentClosedReport>("/api/settings/opponents/report"),
  opponentsWatchRun: () => j<{ job_id: number; status: string }>(
    "/api/settings/opponents/run", { method: "POST" }),
  opponentsCountriesRun: () => j<{ job_id: number; status: string }>(
    "/api/settings/opponents/countries/run", { method: "POST" }),
  backups: () => j<{ backups: BackupFile[] }>("/api/settings/backups"),
  backupRun: () => j<BackupRunResult>("/api/settings/backups/run",
    { method: "POST" }),
  backupDelete: (name: string) =>
    j<{ deleted: string }>(`/api/settings/backups/${encodeURIComponent(name)}`,
      { method: "DELETE" }),
  wipeAccountData: (username: string, opts?: { also_settings?: boolean }) =>
    j<{ games: number; handles: string[]; settings_reset: boolean }>(
      "/api/accounts/data", {
      method: "DELETE", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, ...opts }),
    }),
  dbLocation: () => j<DbLocation>("/api/settings/db"),
  setDbLocation: (path: string, mode: "move" | "new") =>
    j<DbMoveResult>("/api/settings/db", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ path, mode }),
    }),
  saveSettings: (s: Partial<LlmSettings>, account?: string) =>
    j<{ settings: LlmSettings }>(
      `/api/settings${account ? `?account=${encodeURIComponent(account)}` : ""}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ settings: s }),
      }),
  testSettings: (account?: string) =>
    j<SettingsTestResult>(
      `/api/settings/test${account ? `?account=${encodeURIComponent(account)}` : ""}`,
      { method: "POST" }),
  llmUsage: (account?: string) =>
    j<LlmUsageSummary>(
      `/api/llm/usage${account ? `?account=${encodeURIComponent(account)}` : ""}`),
};

export const LABELS: Record<Label, { name: string; bg: string; fg: string; shape: "circle" | "square" | "diamond"; glyph: string; icon: string }> = {
  blunder:     { name: "Blunder",     bg: "#c0392b", fg: "#fff",    shape: "square",  glyph: "??", icon: "blunder" },
  mistake:     { name: "Mistake",     bg: "#e8722c", fg: "#fff",    shape: "square",  glyph: "?!", icon: "mistake" },
  inaccuracy:  { name: "Inaccuracy",  bg: "#e3c11c", fg: "#3b2f00", shape: "square",  glyph: "?",  icon: "inaccuracy" },
  dubious:     { name: "Dubious",     bg: "#8f6f1f", fg: "#fff",    shape: "circle",  glyph: "?",  icon: "dubious" },
  good:        { name: "Good",        bg: "#3f9d5a", fg: "#fff",    shape: "circle",  glyph: "!",  icon: "good" },
  excellent:   { name: "Excellent",   bg: "#2f8f4e", fg: "#fff",    shape: "circle",  glyph: "!",  icon: "excellent" },
  best:        { name: "Best",        bg: "#1f7a3d", fg: "#fff",    shape: "circle",  glyph: "★",  icon: "best" },
  brilliant:   { name: "Brilliant",   bg: "#149fbf", fg: "#fff",    shape: "diamond", glyph: "!!", icon: "brilliant" },
};

/** chess.com display order for badge counts */
export const LABEL_ORDER: Label[] = ["brilliant", "best", "excellent", "good", "inaccuracy", "mistake", "blunder"];

/** chess.com-style logistic: centipawns (side-to-move POV) -> bar fill 0..1 */
export function evalBar(m: Move, forWhite: boolean): number {
  if (m.eval.mate_in != null) {
    const whiteMates = m.eval.mate_in > 0;
    return forWhite ? (whiteMates ? 1 : 0) : (whiteMates ? 0 : 1);
  }
  const cp = m.eval.cp ?? 0;
  const white = m.eval.before_fen.split(" ")[1] === "w" ? cp : -cp;
  return 1 / (1 + Math.exp(-white / 300));
}

export function evalText(m: Move): string {
  if (m.eval.mate_in != null) return `M${Math.abs(m.eval.mate_in)}`;
  if (m.eval.cp == null) return "—";
  const p = (m.eval.cp / 100).toFixed(1);
  return m.eval.cp > 0 ? `+${p}` : p;
}

export function clockText(ms: number | null): string {
  if (ms == null) return "";
  const s = ms / 1000;
  return s >= 60 ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}` : `${s.toFixed(1)}s`;
}
