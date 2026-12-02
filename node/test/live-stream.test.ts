import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { attachHumanize } from "../src/humanize.js";
import { makePersona, mulberry32, planTyping, planMove, type Persona } from "../src/motion.js";
import {
  applySoftwareGpuDefault, hostGpuIsSoftware, windowsVideoAdapterNames, resetWindowsAdapterCache,
} from "../src/warnings.js";

const noop = async () => undefined;
const fakePage = () => {
  const proto = { fill: noop, click: noop, type: noop, dblclick: noop, hover: noop, press: noop,
    pressSequentially: noop, clear: noop, tap: noop, check: noop, uncheck: noop, dragTo: noop, page: () => null };
  return {
    mouse: { move: noop, click: noop, wheel: noop, down: noop, up: noop },
    keyboard: { type: noop, press: noop, down: noop, up: noop, insertText: noop },
    click: noop, hover: noop, dblclick: noop, fill: noop, press: noop, type: noop, focus: noop,
    evaluate: async () => undefined, on: () => undefined, mainFrame: () => ({}), waitForTimeout: noop,
    locator: () => Object.create(proto),
  } as any;
};

describe("live input stream is unseeded per page", () => {
  it("same profile, two pages: identical persona traits, different typing timelines", async () => {
    const a = fakePage(), b = fakePage();
    await attachHumanize({} as never, a, { humanize: true, seed: "profile-1" });
    await attachHumanize({} as never, b, { humanize: true, seed: "profile-1" });
    expect(a._ant0BrowserPersona).toEqual(b._ant0BrowserPersona);
    expect(a._ant0BrowserPersona).toEqual(makePersona("profile-1"));
    const ta = planTyping("hello world, same script", a._ant0BrowserPersona, a._ant0BrowserRng);
    const tb = planTyping("hello world, same script", b._ant0BrowserPersona, b._ant0BrowserRng);
    expect(ta.map((e) => e.at)).not.toEqual(tb.map((e) => e.at));
  });
  it("an injected rng (test hook) keeps playback deterministic", async () => {
    const a = fakePage(), b = fakePage();
    await attachHumanize({} as never, a, { humanize: true, seed: "p", rng: mulberry32(7) });
    await attachHumanize({} as never, b, { humanize: true, seed: "p", rng: mulberry32(7) });
    expect(planTyping("abc def", a._ant0BrowserPersona, a._ant0BrowserRng))
      .toEqual(planTyping("abc def", b._ant0BrowserPersona, b._ant0BrowserRng));
  });
});

describe("a key never goes down while it is still held", () => {
  it("holds for non-adjacent repeats (banana, aaa bab) across many seeds", () => {
    const p = makePersona("k");
    for (const text of ["banana", "aaa bab", "abababab", "Banana Bandana"]) {
      for (let seed = 1; seed <= 3000; seed++) {
        const held = new Map<string, number>(); // key -> last up
        const downs = new Set<string>();
        for (const e of planTyping(text, p, mulberry32(seed), { typoRate: 0 })) {
          if (e.kind === "down") {
            expect(downs.has(e.key), `${text} #${seed} ${e.key} down while held`).toBe(false);
            downs.add(e.key);
            const up = held.get(e.key);
            if (up !== undefined) expect(e.at).toBeGreaterThanOrEqual(up + 15 - 1e-9);
          } else { downs.delete(e.key); held.set(e.key, e.at); }
        }
      }
    }
  });
});

describe("Persona typeSpeed / overshootProb are optional", () => {
  it("a hand-built Persona without them compiles and behaves like the defaults", () => {
    const full = makePersona("x");
    const { typeSpeed: _t, overshootProb: _o, ...rest } = full;
    const bare: Persona = rest;   // type-level: compiles without the two fields
    const withDefaults: Persona = { ...rest, typeSpeed: 1.0, overshootProb: 0.28 };
    expect(planTyping("hello there", bare, mulberry32(3))).toEqual(planTyping("hello there", withDefaults, mulberry32(3)));
    expect(planMove({ x: 0, y: 0 }, { x: 600, y: 300 }, bare, { rng: mulberry32(5) }))
      .toEqual(planMove({ x: 0, y: 0 }, { x: 600, y: 300 }, withDefaults, { rng: mulberry32(5) }));
  });
});

describe("software-GPU default on old engines", () => {
  let err: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { err = vi.spyOn(process.stderr, "write").mockImplementation(() => true); });
  afterEach(() => { err.mockRestore(); });
  const sw = { windowsAdapters: async () => ["Microsoft Basic Display Adapter"] };
  it("is skipped before ant0.8 (no setting, no warning); applied on ant0.8 and dev", async () => {
    for (const v of ["158.0.8127.18-ant0.7", undefined]) {
      const fp: Record<string, unknown> = {};
      expect(await applySoftwareGpuDefault(fp, "synthetic", false, "win32", sw, { version: v })).toBe(false);
      expect("gpuStringSpoof" in fp).toBe(false);
    }
    expect(err.mock.calls.length).toBe(0);
    for (const v of ["158.0.8127.18-ant0.8", "158.0.8127.18-ant0.dev"]) {
      const fp: Record<string, unknown> = {};
      expect(await applySoftwareGpuDefault(fp, "synthetic", true, "win32", sw, { version: v })).toBe(true);
      expect(fp.gpuStringSpoof).toBe(false);
    }
  });
  it("an explicit value still behaves as before on an old engine", async () => {
    const fp: Record<string, unknown> = { gpuStringSpoof: true };
    expect(await applySoftwareGpuDefault(fp, "synthetic", true, "win32", sw, { version: "158.0.8127.18-ant0.7" })).toBe(false);
    expect(fp.gpuStringSpoof).toBe(true);
  });
});

describe("Windows adapter probe is async and shared", () => {
  it("caches one promise for concurrent callers and does not block", async () => {
    resetWindowsAdapterCache();
    const p1 = windowsVideoAdapterNames(), p2 = windowsVideoAdapterNames();
    expect(p1).toBe(p2);
    expect(p1).toBeInstanceOf(Promise);
    expect(await p1).toEqual([]);          // no powershell here: "could not tell"
    resetWindowsAdapterCache();
    expect(await hostGpuIsSoftware("win32", { windowsAdapters: async () => ["Microsoft Basic Render Driver"] })).toBe(true);
  });
});
