// Locks the synthesized drill audio: game-over triad, verdict chimes up/down,
// the mute switch and graceful silence without WebAudio.
import { beforeEach, describe, expect, test, vi } from "vitest";

type Tones = { f0: number; f1: number; started: boolean };

function fakeAudio() {
  const tones: Tones[] = [];
  let resumed = 0;
  class FakeAudioContext {
    state = "running";
    currentTime = 1;
    destination = { connect: () => {} };
    resume() { resumed++; this.state = "running"; return Promise.resolve(); }
    createOscillator() {
      const tone = { f0: 0, f1: 0, started: false } as Tones;
      tones.push(tone);
      return {
        type: "",
        frequency: {
          setValueAtTime: (f: number) => { tone.f0 = f; },
          exponentialRampToValueAtTime: (f: number) => { tone.f1 = f; },
        },
        connect: (n: unknown) => n,
        start: () => { tone.started = true; },
        stop: () => {},
      };
    }
    createGain() {
      return {
        gain: {
          setValueAtTime: () => {}, linearRampToValueAtTime: () => {},
          exponentialRampToValueAtTime: () => {},
        },
        connect: (n: unknown) => n,
      };
    }
  }
  return { tones, AudioContext: FakeAudioContext, resumed: () => resumed };
}

  beforeEach(() => {
    // sound.ts keeps a module-level AudioContext cache: reset it per test
    vi.resetModules();
  });

describe("sound", () => {
  test("playGameOver plays the descending triad 660/520/392", async () => {
    const a = fakeAudio();
    vi.stubGlobal("AudioContext", a.AudioContext);
    const s = await import("../src/lib/sound.ts");
    s.playGameOver();
    expect(a.tones.map((t) => t.f0)).toEqual([660, 520, 392]);
    // no glide: exponentialRampToValueAtTime was never called (f1 stays 0)
    expect(a.tones.every((t) => t.started && t.f1 === 0)).toBe(true);
  });

  test("playVerdict(hit) plays the rising triad, miss plays one glide", async () => {
    const a = fakeAudio();
    vi.stubGlobal("AudioContext", a.AudioContext);
    const s = await import("../src/lib/sound.ts");
    s.playVerdict(true);
    expect(a.tones.map((t) => t.f0)).toEqual([523, 659, 784]);
    const b = fakeAudio();
    vi.stubGlobal("AudioContext", b.AudioContext);
    vi.resetModules();
    const s2 = await import("../src/lib/sound.ts");
    s2.playVerdict(false);
    expect(b.tones).toHaveLength(1);
    expect(b.tones[0].f0).toBe(330);
    expect(b.tones[0].f1).toBe(233);
  });

  test("mute switch silences every sound", async () => {
    const a = fakeAudio();
    vi.stubGlobal("AudioContext", a.AudioContext);
    const s = await import("../src/lib/sound.ts");
    s.setSoundsEnabled(false);
    s.playGameOver();
    s.playVerdict(true);
    expect(a.tones).toHaveLength(0);
  });

  test("suspended context is resumed before playing", async () => {
    const a = fakeAudio();
    class Suspended extends a.AudioContext { state = "suspended"; }
    vi.stubGlobal("AudioContext", Suspended);
    const s = await import("../src/lib/sound.ts");
    s.playGameOver();
    expect(a.resumed()).toBe(1);
    expect(a.tones).toHaveLength(3);
  });

  test("no AudioContext (unsupported/blocked) stays silent instead of throwing", async () => {
    vi.stubGlobal("AudioContext", class { constructor() { throw new Error("blocked"); } });
    const s = await import("../src/lib/sound.ts");
    expect(() => s.primeAudio()).not.toThrow();
    expect(() => s.playGameOver()).not.toThrow();
    expect(() => s.playVerdict(false)).not.toThrow();
  });
});
