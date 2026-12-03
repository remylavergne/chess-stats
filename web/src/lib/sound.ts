// Drill sounds, synthesized with WebAudio — no mp3s in the repo. The piece
// drop knock is gone (user request), but a drop that ENDS the game still
// gets the soft descending triad — that is the "winning/losing song" the
// user asked to keep — and the verdict chime (rising = found it, falling =
// missed it) fires when Stockfish's grade lands. Ramped sine tones
// throughout: a gain starting at full level reads as crackle. The
// AudioContext is primed on page mount so the first drag never pays
// construction cost.

let ctx: AudioContext | null = null;

function audio(): AudioContext | null {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  } catch {
    return null; // no audio in this browser — stay silent
  }
}

/** Build the context early (autoplay policy leaves it suspended until the
 * first gesture; playVerdict resumes it). */
export function primeAudio() { audio(); }

/** One tone: optional glide f0→f1, soft 5 ms attack, exp decay. */
function tone(ac: AudioContext, t0: number, f0: number, f1: number, peak: number, dur: number) {
  const osc = ac.createOscillator();
  osc.type = "sine";
  osc.frequency.setValueAtTime(f0, t0);
  if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(f1, t0 + dur * 0.6);
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(peak, t0 + 0.005);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  osc.connect(g).connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.01);
}

let enabled = true;
export function setSoundsEnabled(on: boolean) { enabled = on; }

/** The one drop sound that stayed: your move ends the position, so the
 * board gets the soft descending triad (the "winning/losing song" named by
 * the user). Ordinary piece moves are silent. */
export function playGameOver() {
  if (!enabled) return;
  const ac = audio();
  if (!ac) return;
  const t = ac.currentTime;
  [660, 520, 392].forEach((f, i) => tone(ac, t + 0.05 + i * 0.11, f, f, 0.09, 0.28));
}

/** Verdict chime, fired when Stockfish's grade comes back — the other
 * win/lose motif: rising = found it, falling = missed it. */
export function playVerdict(hit: boolean) {
  if (!enabled) return;
  const ac = audio();
  if (!ac) return;
  const t = ac.currentTime;
  if (hit) {
    [523, 659, 784].forEach((f, i) => tone(ac, t + i * 0.08, f, f, 0.12, 0.16));
  } else {
    tone(ac, t, 330, 233, 0.15, 0.22);
  }
}
