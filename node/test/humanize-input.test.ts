import { describe, it, expect } from "vitest";
import {
  makePersona, planMove, planWheel, planTyping, needsShift, clickHold, keyDwell, dragDwell, mulberry32,
  type TypeEvent,
} from "../src/motion.js";
import { FRAME_MS, playSteps, playTyping, type PlayClock } from "../src/humanize.js";

// Offline distribution checks for the input model. Every run is seeded (mulberry32 + persona seeds), so
// the numbers are deterministic; the bounds are tolerant around human reference values, not tight fits.

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const mean = (a: number[]) => sum(a) / a.length;
const sd = (a: number[]) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };
const q = (a: number[], f: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * f))];
const median = (a: number[]) => q(a, 0.5);

describe("planMove: Fitts, path shape, overshoot", () => {
  const W = [18, 24, 40, 60, 90, 120];
  const runs = Array.from({ length: 1200 }, (_, k) => {
    const p = makePersona("persona-" + (k % 30)), rng = mulberry32(k + 7);
    const D = 120 + rng() * 700, ang = rng() * 2 * Math.PI, w = W[k % W.length];
    const from = { x: 500, y: 400 }, to = { x: 500 + D * Math.cos(ang), y: 400 + D * Math.sin(ang) };
    const steps = planMove(from, to, p, { targetW: w, rng });
    const ux = (to.x - from.x) / D, uy = (to.y - from.y) / D;
    let t = 0, len = 0, px = from.x, py = from.y, dev = 0, along = 0;
    for (const s of steps) {
      t += s.sleepMs; len += Math.hypot(s.x - px, s.y - py); px = s.x; py = s.y;
      const rx = s.x - from.x, ry = s.y - from.y;
      dev = Math.max(dev, Math.abs(-rx * uy + ry * ux)); along = Math.max(along, rx * ux + ry * uy);
    }
    return { id: Math.log2(D / w + 1), mt: t, straight: D / len, dev: dev / D, over: along - D };
  });

  it("movement time follows Fitts with a human-like intercept/slope and a real fit", () => {
    const x = runs.map((r) => r.id), y = runs.map((r) => r.mt);
    const mx = mean(x), my = mean(y);
    const sxy = sum(x.map((v, i) => (v - mx) * (y[i] - my))), sxx = sum(x.map((v) => (v - mx) ** 2)), syy = sum(y.map((v) => (v - my) ** 2));
    const b = sxy / sxx, a = my - b * mx, r2 = (sxy * sxy) / (sxx * syy);
    expect(r2).toBeGreaterThan(0.4);          // 0.09 before targetW was passed through; measured ≈0.6
    expect(a).toBeGreaterThan(100); expect(a).toBeLessThan(320);   // published ≈200, measured ≈180
    expect(b).toBeGreaterThan(110); expect(b).toBeLessThan(210);   // published ≈167, measured ≈140
  });

  it("paths are curved: straightness ≈0.93, max deviation ≈10% of the chord", () => {
    expect(mean(runs.map((r) => r.straight))).toBeGreaterThan(0.9);
    expect(mean(runs.map((r) => r.straight))).toBeLessThan(0.96);      // 0.992 before
    expect(median(runs.map((r) => r.dev))).toBeGreaterThan(0.06);
    expect(median(runs.map((r) => r.dev))).toBeLessThan(0.14);         // 0.017 before
  });

  it("overshoots the target by >3 px in about 28% of reaches (never in the old ~0%)", () => {
    const rate = runs.filter((r) => r.over > 3).length / runs.length;
    expect(rate).toBeGreaterThan(0.18);
    expect(rate).toBeLessThan(0.4);
  });

  it("a smaller target takes longer at equal distance (targetW reaches the planner)", () => {
    const p = makePersona("w");
    const mt = (w: number) => mean(Array.from({ length: 40 }, (_, k) =>
      sum(planMove({ x: 100, y: 100 }, { x: 700, y: 140 }, p, { targetW: w, rng: mulberry32(k) }).map((s) => s.sleepMs))));
    expect(mt(14)).toBeGreaterThan(mt(160) * 1.25);
  });

  it("is deterministic: same seed and rng, same plan; different persona, different plan", () => {
    const a = planMove({ x: 10, y: 10 }, { x: 600, y: 300 }, makePersona("s"), { targetW: 30, rng: mulberry32(5) });
    const b = planMove({ x: 10, y: 10 }, { x: 600, y: 300 }, makePersona("s"), { targetW: 30, rng: mulberry32(5) });
    const c = planMove({ x: 10, y: 10 }, { x: 600, y: 300 }, makePersona("t"), { targetW: 30, rng: mulberry32(5) });
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    expect(a[a.length - 1]).toMatchObject({ x: 600, y: 300 });   // always lands exactly
  });
});

describe("holds are log-normal with a long tail", () => {
  const p = makePersona("holds");
  it("click hold: median ≈110, SD ≳50, p95 ≈230, clamped 45–400", () => {
    const h = Array.from({ length: 4000 }, (_, i) => clickHold(p, mulberry32(i)));
    expect(median(h)).toBeGreaterThan(95); expect(median(h)).toBeLessThan(125);
    expect(sd(h)).toBeGreaterThan(45);      // 26 before
    expect(q(h, 0.95)).toBeGreaterThan(190); expect(q(h, 0.95)).toBeLessThan(290);
    expect(Math.min(...h)).toBeGreaterThanOrEqual(45); expect(Math.max(...h)).toBeLessThanOrEqual(400);
  });
  it("key dwell: median ≈91, p5-p95 ≈55-167", () => {
    const h = Array.from({ length: 4000 }, (_, i) => keyDwell(p, mulberry32(i)));
    expect(median(h)).toBeGreaterThan(82); expect(median(h)).toBeLessThan(100);
    expect(q(h, 0.05)).toBeGreaterThan(42); expect(q(h, 0.05)).toBeLessThan(68);
    expect(q(h, 0.95)).toBeGreaterThan(135); expect(q(h, 0.95)).toBeLessThan(200);
  });
  it("drag dwell: log-normal around the persona window, floor kept, tail may pass the window", () => {
    const d = Array.from({ length: 2000 }, (_, i) => dragDwell(p, mulberry32(i)));
    const g = d.map((x) => x.grabMs);
    expect(Math.min(...g)).toBeGreaterThanOrEqual(p.grabMinMs);
    expect(Math.max(...g)).toBeLessThanOrEqual(p.grabMaxMs * 1.6);
    expect(median(g)).toBeGreaterThan(190); expect(median(g)).toBeLessThan(245);
    expect(Math.min(...d.map((x) => x.releaseMs))).toBeGreaterThanOrEqual(p.releaseMinMs);
  });
});

describe("planWheel: notches", () => {
  it("400 px = 4 events of 100, one distinct delta, ~47 ms gaps", () => {
    const gaps: number[] = [];
    for (let k = 0; k < 300; k++) {
      const ev = planWheel(0, 400, mulberry32(k));
      expect(ev).toHaveLength(4);
      expect(new Set(ev.map((e) => e.dy))).toEqual(new Set([100]));
      expect(ev.every((e) => e.dx === 0)).toBe(true);
      expect(ev[3].sleepMs).toBe(0);
      gaps.push(...ev.slice(0, 3).map((e) => e.sleepMs));
    }
    expect(median(gaps)).toBeGreaterThan(40); expect(median(gaps)).toBeLessThan(56);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(16); expect(Math.max(...gaps)).toBeLessThanOrEqual(300);
  });
  it("puts the remainder on the last event, keeps the total, and handles up/left/tiny", () => {
    const ev = planWheel(0, 450, mulberry32(1));
    expect(ev.map((e) => e.dy)).toEqual([100, 100, 100, 100, 50]);
    expect(sum(planWheel(0, -730, mulberry32(2)).map((e) => e.dy))).toBe(-730);
    expect(planWheel(0, -730, mulberry32(2)).every((e) => e.dy <= -30)).toBe(true);
    expect(planWheel(-240, 0, mulberry32(3)).map((e) => e.dx)).toEqual([-100, -140]);
    expect(planWheel(0, 30, mulberry32(4))).toEqual([{ dx: 0, dy: 30, sleepMs: 0 }]);
    expect(planWheel(0, 0)).toEqual([]);
    expect(new Set(planWheel(0, 1000, mulberry32(5)).map((e) => e.dy)).size).toBeLessThanOrEqual(2);
  });
  it("is deterministic", () => {
    expect(planWheel(0, 800, mulberry32(9))).toEqual(planWheel(0, 800, mulberry32(9)));
  });
});

// ---- typing -------------------------------------------------------------------------------------
const SAMPLE = "The quick brown Fox jumps over the lazy dog, then asks: Why? It's 42 degrees today and we should go outside.";

// Pair up each non-Shift key's down with its up (in event order, per key).
function keySpans(ev: TypeEvent[]) {
  const spans: { d: number; u: number; k: string }[] = [], open = new Map<string, number[]>();
  for (const e of ev) {
    if (e.key === "Shift") continue;
    if (e.kind === "down") { spans.push({ d: e.at, u: NaN, k: e.key }); (open.get(e.key) ?? open.set(e.key, []).get(e.key)!).push(spans.length - 1); }
    else spans[open.get(e.key)!.shift()!].u = e.at;
  }
  return spans;
}

describe("planTyping: timeline statistics", () => {
  const dd: number[] = [], flight: number[] = [], dwell: number[] = [];
  for (let k = 0; k < 200; k++) {
    const sp = keySpans(planTyping(SAMPLE, makePersona("u" + (k % 20)), mulberry32(k), { typoRate: 0 }));
    for (let i = 1; i < sp.length; i++) { dd.push(sp[i].d - sp[i - 1].d); flight.push(sp[i].d - sp[i - 1].u); }
    dwell.push(...sp.map((s) => s.u - s.d));
  }
  it("inter-key (down-to-down) median ≈175 ms with a wide spread", () => {
    expect(median(dd)).toBeGreaterThan(150); expect(median(dd)).toBeLessThan(205);
    expect(sd(dd)).toBeGreaterThan(130);       // 76 before; human 250
    expect(q(dd, 0.95)).toBeGreaterThan(400);
  });
  it("about 17% of key pairs overlap (next keydown before the previous keyup)", () => {
    const rate = flight.filter((f) => f < 0).length / flight.length;
    expect(rate).toBeGreaterThan(0.09); expect(rate).toBeLessThan(0.26);   // 0 before
  });
  it("dwell median ≈91 ms", () => {
    expect(median(dwell)).toBeGreaterThan(80); expect(median(dwell)).toBeLessThan(102);
  });
  it("typing speed is a per-identity trait: persona means differ, one persona stays stable", () => {
    const m = (seed: string) => mean(Array.from({ length: 60 }, (_, k) => {
      const sp = keySpans(planTyping(SAMPLE, makePersona(seed), mulberry32(k), { typoRate: 0 }));
      return (sp[sp.length - 1].d - sp[0].d) / (sp.length - 1);
    }));
    const ms = ["a", "b", "c", "d", "e", "f"].map(m);
    expect(Math.max(...ms) / Math.min(...ms)).toBeGreaterThan(1.1);
    expect(m("a")).toBeCloseTo(m("a"), 6);
  });
  it("is deterministic under the seed", () => {
    expect(planTyping(SAMPLE, makePersona("z"), mulberry32(3))).toEqual(planTyping(SAMPLE, makePersona("z"), mulberry32(3)));
    expect(planTyping(SAMPLE, makePersona("z"), mulberry32(3))).not.toEqual(planTyping(SAMPLE, makePersona("z"), mulberry32(4)));
  });
});

// A model of Playwright's keyboard (US layout): Shift tracked as a modifier, and a held Shift turns a
// base key into its shifted character (a→A, 1→!). Records what would be typed.
function fakeKeyboard() {
  const shiftedDigit: Record<string, string> = { "1": "!", "2": "@", "3": "#", "4": "$", "5": "%", "6": "^", "7": "&", "8": "*", "9": "(", "0": ")", "-": "_", ";": ":", "'": '"', ",": "<", ".": ">", "/": "?" };
  const log: string[] = []; const down = new Set<string>(); let typed = "";
  return {
    log, typed: () => typed, down,
    async down_(k: string) {
      if (k !== "Shift" && k !== "Backspace" && (k.length !== 1 || k === "é")) throw new Error("Unknown key"); // before any state change, as Playwright
      down.add(k); log.push("d:" + k);
      if (k === "Shift") return;
      if (k === "Backspace") { typed = typed.slice(0, -1); return; }
      const sh = down.has("Shift");
      typed += sh ? (/[a-z]/.test(k) ? k.toUpperCase() : shiftedDigit[k] ?? k) : k;
    },
    async up_(k: string) { down.delete(k); log.push("u:" + k); },
    async type_(t: string) { typed += t; log.push("t:" + t); },
  };
}
const noWait: PlayClock = { now: () => 0, sleep: async () => {} };
const play = async (ev: TypeEvent[], kb = fakeKeyboard()) => {
  await playTyping(ev, { down: kb.down_, up: kb.up_, type: kb.type_ }, noWait);
  return kb;
};

describe("planTyping + playTyping: correctness under overlap and Shift", () => {
  const TEXTS = [SAMPLE, "ABC def GHI jkl", "Hello, World! (Test) #1 @home 50% & more_stuff: \"quoted\" ?", "aaaa bbbb  zzzz", "AaAaBb"];
  it("types exactly the requested text, for every seed (typos disabled)", async () => {
    for (const t of TEXTS) for (let k = 0; k < 30; k++) {
      const kb = await play(planTyping(t, makePersona("p" + k), mulberry32(k), { typoRate: 0 }));
      expect(kb.typed()).toBe(t);
      expect(kb.down.size).toBe(0);   // nothing stuck
    }
  });
  it("types the requested text even with typos (typed, backspaced, retyped)", async () => {
    for (let k = 0; k < 40; k++) {
      const kb = await play(planTyping(SAMPLE, makePersona("ty" + k), mulberry32(k), { typoRate: 0.15 }));
      expect(kb.typed()).toBe(SAMPLE);
    }
  });
  it("keydowns are in text order; overlap never reorders characters", () => {
    for (let k = 0; k < 60; k++) {
      const ev = planTyping(SAMPLE, makePersona("o" + k), mulberry32(k), { typoRate: 0 });
      const downs = ev.filter((e) => e.kind === "down" && e.key !== "Shift").map((e) => e.key).join("");
      expect(downs).toBe(SAMPLE);
      for (let i = 1; i < ev.length; i++) expect(ev[i].at).toBeGreaterThanOrEqual(ev[i - 1].at);
      expect(keySpans(ev).some((s, i, a) => i > 0 && s.d < a[i - 1].u)).toBe(true); // overlap does occur
    }
  });
  it("a repeated key never overlaps itself", () => {
    for (let k = 0; k < 50; k++) {
      const sp = keySpans(planTyping("aaaa  bbbb", makePersona("r" + k), mulberry32(k), { typoRate: 0 }));
      for (let i = 1; i < sp.length; i++) if (sp[i].k === sp[i - 1].k) expect(sp[i].d).toBeGreaterThan(sp[i - 1].u);
    }
  });
  it("Shift modifiers: brackets each shifted char, and no other key is down while it is held", () => {
    for (let k = 0; k < 60; k++) {
      const ev = planTyping(TEXTS[2] + TEXTS[1], makePersona("m" + k), mulberry32(k), { typoRate: 0.05 });
      const held = new Set<string>(); let shift = false;
      for (const e of ev) {
        if (e.key === "Shift") { if (e.kind === "down") { expect(held.size).toBe(0); shift = true; } else shift = false; continue; }
        if (e.kind === "down") { if (shift) expect(needsShift(e.key)).toBe(true); else expect(needsShift(e.key)).toBe(false); held.add(e.key); }
        else held.delete(e.key);
        if (shift && e.kind === "down") expect(held.size).toBe(1);
      }
      expect(shift).toBe(false);
    }
  });
  it("falls back to type() for a key with no layout mapping and still releases everything", async () => {
    const kb = await play(planTyping("aéb", makePersona("fb"), mulberry32(1), { typoRate: 0 }));
    expect(kb.typed()).toBe("aéb");
    expect(kb.log).toContain("t:é");
    expect(kb.log).not.toContain("u:é");
    expect(kb.down.size).toBe(0);
  });
  it("releases held keys if playback is cut short", async () => {
    const kb = fakeKeyboard();
    const ev = planTyping("Hi", makePersona("cut"), mulberry32(2), { typoRate: 0 });
    await playTyping(ev.slice(0, 3), { down: kb.down_, up: kb.up_, type: kb.type_ }, noWait);
    expect(kb.down.size).toBe(0);
  });
});

// ---- wall-clock playback --------------------------------------------------------------------------
describe("playSteps: wall-clock playback", () => {
  // A fake clock where every move costs `ack` ms (the per-frame acknowledgement) and sleep advances time.
  const mk = (ack: number) => {
    let t = 0; const calls: number[] = [];
    const clock: PlayClock = { now: () => t, sleep: async (ms) => { t += ms; } };
    return { clock, calls, move: async (s: { x: number }) => { calls.push(s.x); t += ack; }, time: () => t };
  };
  const plan = (n: number, dt: number) => Array.from({ length: n }, (_, i) => ({ x: i, y: 0, sleepMs: dt }));

  it("a 16.7 ms ack no longer stretches a 7.7 ms plan: total time ≈ plan time, last sample delivered", async () => {
    const f = mk(16.7), steps = plan(100, 7.7);
    const sent = await playSteps(steps, f.move, f.clock);
    expect(f.calls[f.calls.length - 1]).toBe(99);
    expect(sent).toBeLessThan(60);                       // samples in the past were skipped
    expect(f.time()).toBeLessThan(770 * 1.1 + 20);       // old behaviour: 100 × (16.7 + 7.7) ≈ 2440 ms
    expect(f.time()).toBeGreaterThan(770 * 0.95);
  });
  it("frame pacing: fast ack gives ~16 ms cadence, never two dispatches under one frame apart, last point sent", async () => {
    let t = 0; const at: number[] = [], xs: number[] = [];
    const clock: PlayClock = { now: () => t, sleep: async (ms) => { t += ms; } };
    const steps = plan(100, 7.7);
    await playSteps(steps, async (s) => { at.push(t); xs.push(s.x); t += 0.5; }, clock);
    expect(FRAME_MS).toBe(16);
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(FRAME_MS - 1e-9);
    expect(xs[xs.length - 1]).toBe(99);
    const gaps = at.slice(1).map((v, i) => v - at[i]);
    expect(gaps.reduce((a, b) => a + b, 0) / gaps.length).toBeLessThan(FRAME_MS + 4);
    expect(t).toBeLessThan(770 + FRAME_MS + 1);
  });
  it("frame pacing: a slow dispatcher (30 ms) skips samples and the total stays near the plan", async () => {
    let t = 0; const at: number[] = [], xs: number[] = [];
    const clock: PlayClock = { now: () => t, sleep: async (ms) => { t += ms; } };
    await playSteps(plan(100, 7.7), async (s) => { at.push(t); xs.push(s.x); t += 30; }, clock);
    expect(xs[xs.length - 1]).toBe(99);
    expect(xs.length).toBeLessThan(40);
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(FRAME_MS);
    expect(t).toBeLessThan(770 + 30 + 30 + 1);
  });
  it("always lands on the last sample even when everything is late, and tolerates empty/aborting plans", async () => {
    const f = mk(200);
    await playSteps(plan(20, 5), f.move, f.clock);
    expect(f.calls[f.calls.length - 1]).toBe(19);
    expect(await playSteps([], f.move, f.clock)).toBe(0);
    let n = 0;
    await playSteps(plan(10, 5), async () => { if (++n === 3) throw new Error("detached"); }, mk(1).clock);
    expect(n).toBe(3);
  });
});
