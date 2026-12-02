// Human motion core — the trajectory/timing model shared by every humanized input path.
//
// PURE (no Playwright, no I/O): given a start point, a target, and a seeded `Persona`, it returns a
// list of `Step`s (absolute cursor coordinates + a post-step sleep). The wrapper (humanize.ts)
// walks the steps with the engine's NATIVE mouse.move + an off-protocol sleep, so the whole path is
// trusted input. Keeping the math here (a) unifies Node/Python so they can't drift, (b) makes it
// unit-testable offline, and (c) lets motionscore.ts score generated paths without a browser.
//
// Model — why these choices (mapped to what behavioral collectors actually measure):
//   • Minimum-jerk submovements. A human reach is a primary ballistic submovement plus 1–2 corrective
//     ones (Meyer's optimized-submovement model), each following the minimum-jerk profile
//     s(τ)=10τ³−15τ⁴+6τ⁵ (speed 30τ²(1−τ)², peaking at τ=0.5). Composing them yields the mid-path
//     velocity peak, the decelerating Fitts homing phase, and natural overshoot→correction reversals —
//     none of which a single ease curve produces. (A single bezier peaks at the wrong place and has
//     exactly one submovement — a structural tell.)
//   • Fitts's law duration. Movement time = a + b·log2(D/W+1), not ∝ distance, so duration is
//     statistically human across short-big vs long-small targets (a distribution a script can check).
//   • Colored noise. Sub-pixel jitter = slow Ornstein–Uhlenbeck drift + a band-limited 8–12 Hz
//     physiological tremor, not flat white gauss (whose flat spectrum is itself detectable).
//   • Seeded persona. One motor signature (mean speed, tremor, overshoot, handedness bias, cadence)
//     is drawn per identity from the fingerprint seed, so behavior is consistent WITHIN a session and
//     unlinkable across seeds — the same coherence model as the rest of the persona.
//   • Endpoint dwells. Grab hesitation after mouse.down and a pre-release settle before mouse.up (the
//     two worst slider tells: real ~130–360 ms grab / ~90–230 ms release vs a scripted few ms).
//
// NOTE on the 2/3 power law: it governs continuous CURVED drawing, not discrete point-to-point
// reaches, so imposing it on a reach would corrupt the min-jerk profile. We deliberately do NOT apply
// it during generation; motionscore.ts reports power-law residual only as a diagnostic.

/** A deterministic 0..1 RNG (mulberry32). Same seed ⇒ same stream, so a persona/trajectory is
 * reproducible in tests; production paths pass a fresh unseeded RNG for live micro-variation. */
export type Rng = () => number;

export function mulberry32(seedInt: number): Rng {
  let a = seedInt >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a hash of an arbitrary seed (string or number) to a 32-bit int for the persona RNG. */
export function hashSeed(seed: string | number | undefined): number {
  if (seed === undefined || seed === null) return (Math.random() * 0xffffffff) >>> 0;
  if (typeof seed === "number" && Number.isFinite(seed)) return (Math.abs(seed) * 2654435761) >>> 0;
  const s = String(seed);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Standard-normal sample (Box–Muller) from a given RNG. */
export function gaussFrom(rng: Rng): number {
  let u = 0, v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** The per-identity motor signature. All ranges are chosen to sit inside measured human envelopes. */
export interface Persona {
  seed: number;
  /** Cursor sampling cadence (Hz) → step spacing ≈ 1000/deviceHz ms (real mice: 125–1000 Hz). */
  deviceHz: number;
  /** Physiological tremor frequency (Hz), band 8–12. */
  tremorHz: number;
  /** Tremor amplitude (px). */
  tremorAmp: number;
  /** OU drift amplitude (px) — slow low-frequency wander. */
  driftAmp: number;
  /** OU drift correlation time (ms). */
  driftTau: number;
  /** Base per-sample gaussian jitter (px). */
  jitter: number;
  /** Fitts intercept a (ms) and slope b (ms/bit). */
  fittsA: number;
  fittsB: number;
  /** Fraction of the gap the primary ballistic submovement covers (0.84–0.94). */
  primaryFrac: number;
  /** Overshoot scale as a fraction of distance for the primary landing. */
  overshoot: number;
  /** Max corrective submovements after the primary (1–2, occasionally 3). */
  maxCorrections: number;
  /** Handedness/approach curvature bias (signed, radians-ish) applied to path bow. */
  approachBias: number;
  /** Grab hesitation window after mouse.down (ms). */
  grabMinMs: number;
  grabMaxMs: number;
  /** Pre-release settle window before mouse.up (ms). */
  releaseMinMs: number;
  releaseMaxMs: number;
  /** Click press-hold window — mousedown→mouseup (ms). Human ~60–150; a scripted click is ~2 ms. */
  clickHoldMinMs: number;
  clickHoldMaxMs: number;
  /** Per-key dwell window — keydown→keyup (ms). Human ~45–120 (right-skewed); scripted typing ~2–3 ms. */
  keyDwellMinMs: number;
  keyDwellMaxMs: number;
  /** Per-identity typing speed multiplier on the down-to-down gap (0.8 fast … 1.3 slow). */
  typeSpeed?: number;
  /** Per-identity chance (0.2–0.36) that a reach (D ≥ 40 px) overshoots the target and comes back. */
  overshootProb?: number;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const log2 = (x: number) => Math.log(x) / Math.LN2;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Derive a stable motor persona from a fingerprint seed (or random when unseeded). */
export function makePersona(seed?: string | number): Persona {
  const seedInt = hashSeed(seed);
  const r = mulberry32(seedInt);
  return {
    seed: seedInt,
    deviceHz: Math.round(lerp(110, 155, r())),
    tremorHz: lerp(8, 12, r()),
    tremorAmp: lerp(0.12, 0.5, r()),
    driftAmp: lerp(0.1, 0.4, r()),
    driftTau: lerp(60, 160, r()),
    jitter: lerp(0.25, 0.7, r()),
    fittsA: lerp(90, 150, r()),
    fittsB: lerp(120, 190, r()),
    primaryFrac: lerp(0.84, 0.94, r()),
    overshoot: lerp(0.03, 0.08, r()),
    maxCorrections: r() < 0.15 ? 3 : r() < 0.6 ? 2 : 1,
    approachBias: (r() - 0.5) * 0.5,
    grabMinMs: 130,
    grabMaxMs: 360,
    releaseMinMs: 90,
    releaseMaxMs: 230,
    clickHoldMinMs: 60,
    clickHoldMaxMs: 150,
    keyDwellMinMs: 45,
    keyDwellMaxMs: 120,
    // drawn LAST so every field above keeps its value for an existing seed
    typeSpeed: lerp(0.8, 1.3, r()),
    overshootProb: lerp(0.2, 0.36, r()),
  };
}

/** Log-normal sample: `median · exp(sigma · z)`. */
export function logNormal(median: number, sigma: number, rng: Rng = Math.random): number {
  return median * Math.exp(sigma * gaussFrom(rng));
}

/** A human mousedown→mouseup click hold (ms): log-normal 108·exp(0.45·z) clamped to 45–400 — median
 * ≈110, long right tail (human reference: median 110, SD ≈98). */
export function clickHold(_p: Persona, rng: Rng = Math.random): number {
  return clamp(logNormal(108, 0.45, rng), 45, 400);
}

/** A human per-key keydown→keyup dwell (ms): log-normal, median ≈91 (human p5–p95 55–167), clamped
 * to 40–400. */
export function keyDwell(_p: Persona, rng: Rng = Math.random): number {
  return clamp(logNormal(91, 0.36, rng), 40, 400);
}

export interface Point { x: number; y: number; }
/** One dispatched sample: move the cursor to (x,y), then sleep `sleepMs` before the next. */
export interface Step { x: number; y: number; sleepMs: number; }

export interface PlanOpts {
  /** Target width/height (px) for the Fitts duration + click-point spread. Defaults ~24. */
  targetW?: number;
  targetH?: number;
  /** Append a tiny 1–2 px settling jiggle at the end (used for slider/drag seating). */
  settle?: boolean;
  /** RNG for live micro-variation. Defaults to Math.random (non-reproducible). Pass a seeded Rng in tests. */
  rng?: Rng;
}


/** Cubic bezier point at parameter e (0..1). */
function bez(p0: number, c1: number, c2: number, p1: number, e: number): number {
  const m = 1 - e;
  return m * m * m * p0 + 3 * m * m * e * c1 + 3 * m * e * e * c2 + e * e * e * p1;
}

/** Minimum-jerk easing s(τ)=10τ³−15τ⁴+6τ⁵ (position fraction; speed 30τ²(1−τ)²). */
export function minJerk(tau: number): number {
  const t = clamp(tau, 0, 1);
  return t * t * t * (10 + t * (-15 + 6 * t));
}

/** Sample ONE min-jerk submovement a→b along a slightly bowed path, adding colored noise. Appends to
 * `out`. `t0` is the absolute clock (ms) at the start (for tremor phase continuity). Returns the
 * absolute clock at the end. `land` = put the final sample exactly on b with no noise. */
function sampleSubmove(
  out: Step[], a: Point, b: Point, durMs: number, p: Persona, rng: Rng,
  t0: number, drift: { x: number; y: number }, jit: { x: number; y: number }, tremorPhase: number, land: boolean
): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const dist = Math.hypot(dx, dy) || 1e-6;
  const stepMs = 1000 / p.deviceHz;
  // Cap the sample count so a very long move can't emit thousands of steps (defends the Fitts cap).
  const n = Math.min(180, Math.max(4, Math.round(durMs / stepMs)));
  // perpendicular unit for the path bow; sign follows the persona's handedness bias
  const nx = -dy / dist, ny = dx / dist;
  const bowSign = p.approachBias >= 0 ? 1 : -1;
  // Path bow: peak deviation from the chord is a log-normal fraction of the chord (median ≈9.5%, so a
  // typical reach bends ≈5–10% and an occasional one 15–20%), NOT capped at a fixed pixel length. The
  // second control point carries a random share k of the first one's offset, so the arc is asymmetric
  // (a cubic with offsets o1,o2 peaks at ≈0.375·(o1+o2)); `bow` is solved to hit the drawn peak.
  const devFrac = clamp(logNormal(0.095, 0.5, rng), 0.015, 0.25);
  const k2 = lerp(0.3, 1.1, rng());
  const bow = bowSign * devFrac * dist / (0.375 * (1 + k2));
  const c1x = a.x + dx * 0.33 + nx * bow, c1y = a.y + dy * 0.33 + ny * bow;
  const c2x = a.x + dx * 0.66 + nx * bow * k2, c2y = a.y + dy * 0.66 + ny * bow * k2;
  let t = t0;
  for (let i = 1; i <= n; i++) {
    const e = minJerk(i / n);
    let px = bez(a.x, c1x, c2x, b.x, e);
    let py = bez(a.y, c1y, c2y, b.y, e);
    const last = i === n;
    if (!(last && land)) {
      // Ornstein–Uhlenbeck drift (colored, low-frequency)
      const k = stepMs / p.driftTau;
      drift.x += -k * drift.x + Math.sqrt(2 * k) * p.driftAmp * gaussFrom(rng);
      drift.y += -k * drift.y + Math.sqrt(2 * k) * p.driftAmp * gaussFrom(rng);
      // 8–12 Hz physiological tremor: absolute-clock phase (continuous across submovements), a slow
      // amplitude "breathing", and a slightly DETUNED/phase-offset y axis — real tremor is not a
      // fixed-amplitude tone locked in exact 90° quadrature.
      const tAmp = p.tremorAmp * (0.7 + 0.3 * Math.sin((2 * Math.PI * t) / 850 + tremorPhase));
      const trX = tAmp * Math.sin(tremorPhase + (2 * Math.PI * p.tremorHz * t) / 1000);
      const trY = tAmp * Math.sin(tremorPhase + 1.0 + (2 * Math.PI * (p.tremorHz * 0.93) * t) / 1000);
      // Sub-pixel jitter as a COLORED AR(1) process, not i.i.d. white noise — white noise adds a fresh
      // speed reversal every sample, manufacturing spurious "submovements" and a flat noise spectrum.
      jit.x = 0.7 * jit.x + gaussFrom(rng) * p.jitter * 0.22;
      jit.y = 0.7 * jit.y + gaussFrom(rng) * p.jitter * 0.22;
      px += drift.x + trX + jit.x;
      py += drift.y + trY + jit.y;
    } else {
      px = b.x; py = b.y;
    }
    // device sampling is quite regular (a sharp cadence mode); keep per-sample jitter small so the
    // dt distribution has a mode, unlike a rand(a,b) band. Pauses come from the inter-submovement gap.
    const sleepMs = stepMs * lerp(0.88, 1.12, rng());
    out.push({ x: px, y: py, sleepMs });
    t += sleepMs;
  }
  return t;
}

/**
 * Plan a free cursor move `from`→`to` as a sum of minimum-jerk submovements (primary + corrections)
 * with Fitts-scaled duration and colored noise. Returns the samples to dispatch.
 */
export function planMove(from: Point, to: Point, p: Persona, opts: PlanOpts = {}): Step[] {
  const rng = opts.rng ?? Math.random;
  const W = Math.max(6, opts.targetW ?? 24);
  const H = Math.max(6, opts.targetH ?? W);
  const D = Math.hypot(to.x - from.x, to.y - from.y);
  const out: Step[] = [];
  if (D < 1.5) { out.push({ x: to.x, y: to.y, sleepMs: 1000 / p.deviceHz }); return out; }

  // Fitts movement time (ms) + a little log-normal-ish noise; short hops get a small floor. The floor
  // is itself capped at the 1700 ms ceiling so a very long move can't invert the clamp (lo > hi) and
  // silently blow past the cap.
  const id = log2(D / W + 1);
  const mtLo = Math.min(1700, Math.max(70, 40 + D * 0.6));
  const mt = clamp((p.fittsA + p.fittsB * id) * clamp(Math.exp(0.14 * gaussFrom(rng)), 0.7, 1.45), mtLo, 1700);

  // Submovement targets: primary lands near `to` with a small over/undershoot; corrections close the
  // residual error, each covering ~55–80% of what's left.
  const targets: Point[] = [];
  let gaps: number[];
  if (D >= 40) {
    // Most reaches stop short and home in (primary at ~0.84–0.94 of D, never past the target); a share
    // `overshootProb` (≈28%) fly PAST it by 2.5–7% of D (≥4 px) and come back — the human hook.
    const ux = (to.x - from.x) / D, uy = (to.y - from.y) / D;
    const spread = Math.min(16, D * p.overshoot);
    // Starting inside the target box (e.g. move→click on the same spot) there is nothing to overshoot.
    // The draw is still consumed so the rng stream is unchanged.
    const inside = Math.abs(to.x - from.x) <= W / 2 && Math.abs(to.y - from.y) <= H / 2;
    const over = rng() < (p.overshootProb ?? 0.28) && !inside;
    const along = over
      ? D + clamp(D * lerp(0.025, 0.07, rng()), 4, 36)
      : clamp(D * p.primaryFrac + gaussFrom(rng) * Math.min(8, spread * 0.5), D * 0.6, D - 1.5);
    const perp = gaussFrom(rng) * spread * (over ? 0.5 : 1);
    targets.push({ x: from.x + ux * along - uy * perp, y: from.y + uy * along + ux * perp });
    // 1 correction usually, occasionally 2 (a 3rd is rare) — keeps the corrective-submovement count
    // in the human 1–3 band rather than over-generating homing bumps.
    const nCorr = rng() < 0.08 * p.maxCorrections ? 2 : 1;
    let cur = targets[0];
    for (let i = 0; i < nCorr; i++) {
      const close = lerp(0.55, 0.8, rng());
      const nx = { x: cur.x + (to.x - cur.x) * close, y: cur.y + (to.y - cur.y) * close };
      // tiny lateral error so corrections aren't perfectly collinear
      nx.x += gaussFrom(rng) * 1.2; nx.y += gaussFrom(rng) * 1.2;
      targets.push(nx); cur = nx;
    }
  }
  targets.push({ x: to.x, y: to.y });

  // Allocate MT. The motor re-planning gaps between submovements (40–120 ms) are part of the movement
  // time, so they are drawn first and the submovements share what is left: the plan's TOTAL duration
  // then follows the Fitts time (intercept ≈ fittsA, slope ≈ fittsB) instead of running ~100 ms over.
  const nGaps = targets.length - 1;
  gaps = [];
  for (let i = 0; i < nGaps; i++) gaps.push(lerp(40, 120, rng()));
  const moveMs = Math.max(mt * 0.55, mt - gaps.reduce((x, y) => x + y, 0));
  const segDur: number[] = [];
  if (targets.length === 1) {
    segDur.push(mt);
  } else {
    // Primary gets ~78% of the time (min-jerk peaks at its own mid-point ⇒ global peak lands ~0.35–0.4,
    // the human sweet spot slightly before the whole-gesture midpoint), corrections share the rest.
    segDur.push(moveMs * 0.78);
    const rest = moveMs * 0.22;
    for (let i = 0; i < nGaps; i++) segDur.push((rest / nGaps) * lerp(0.8, 1.2, rng()));
  }

  const drift = { x: 0, y: 0 };
  const jit = { x: 0, y: 0 };
  const tremorPhase = rng() * 2 * Math.PI;
  let a = from, t = 0;
  for (let s = 0; s < targets.length; s++) {
    const b = targets[s];
    const last = s === targets.length - 1;
    t = sampleSubmove(out, a, b, Math.max(20, segDur[s]), p, rng, t, drift, jit, tremorPhase, last && !opts.settle);
    if (!last && out.length) out[out.length - 1].sleepMs += gaps[s]; // motor re-planning gap
    a = b;
  }

  if (opts.settle) {
    // A couple of tiny sub-pixel seating jiggles, then land exactly (slider handle "clunk" into place).
    const jig = 1 + Math.floor(rng() * 2);
    for (let i = 0; i < jig; i++) {
      out.push({ x: to.x + gaussFrom(rng) * 1.4, y: to.y + gaussFrom(rng) * 1.4, sleepMs: lerp(30, 90, rng()) });
    }
    out.push({ x: to.x, y: to.y, sleepMs: 1000 / p.deviceHz });
  }
  return out;
}

/** Grab/release dwell times (ms) for a held-button drag: log-normal around the geometric middle of the
 * persona window (σ 0.3), clamped to [min, 1.6·max] so the tail can run past the window. */
export function dragDwell(p: Persona, rng: Rng = Math.random): { grabMs: number; releaseMs: number } {
  return {
    grabMs: clamp(logNormal(Math.sqrt(p.grabMinMs * p.grabMaxMs), 0.3, rng), p.grabMinMs, p.grabMaxMs * 1.6),
    releaseMs: clamp(logNormal(Math.sqrt(p.releaseMinMs * p.releaseMaxMs), 0.3, rng), p.releaseMinMs, p.releaseMaxMs * 1.6),
  };
}

export interface Box { x: number; y: number; width: number; height: number; }

/** A human click point inside `box`: a 2D gaussian around center, nudged toward the approach side
 * (people undershoot toward where the cursor came from), clamped a couple px inside the edges. */
export function clickPoint(box: Box, from: Point, p: Persona, rng: Rng = Math.random): Point {
  // Already resting inside the target (a mouse.move onto it, then a click): people click where the
  // cursor is instead of re-aiming within the box, with a small hand tremor of 1-3 px per axis so
  // repeated clicks on one box never hit one identical pixel. A tremor that would leave the 2 px
  // inset is reflected back inside; a result on the exact centre is nudged off it.
  if (box.width >= 4 && box.height >= 4 &&
      from.x >= box.x + 2 && from.x <= box.x + box.width - 2 && from.y >= box.y + 2 && from.y <= box.y + box.height - 2) {
    const hix = box.x + box.width - 2, hiy = box.y + box.height - 2;
    const jitter = (v: number, lo: number, hi: number): number => {
      const mag = 1 + Math.floor(rng() * 3);
      const dir = rng() < 0.5 ? -1 : 1;
      let r = v + dir * mag;
      if (r < lo || r > hi) r = v - dir * mag;
      return clamp(r, lo, hi);
    };
    let x = jitter(from.x, box.x + 2, hix), y = jitter(from.y, box.y + 2, hiy);
    const mx = box.x + box.width / 2, my = box.y + box.height / 2;
    if (Math.round(x) === Math.round(mx) && Math.round(y) === Math.round(my)) {
      x = x + 1 <= hix ? x + 1 : x - 1;
    }
    return { x, y };
  }
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  const dx = cx - from.x, dy = cy - from.y;
  const d = Math.hypot(dx, dy) || 1;
  // undershoot bias: pull ~12% of the half-width back toward the approach direction
  const ux = -dx / d, uy = -dy / d;
  const bx = ux * box.width * 0.12, by = uy * box.height * 0.12;
  const x = cx + bx + gaussFrom(rng) * box.width * 0.16;
  const y = cy + by + gaussFrom(rng) * box.height * 0.16;
  // For a box narrower/shorter than the 4 px inset the clamp bounds would invert (lo > hi) and return
  // a point OUTSIDE the element — just use the center for such tiny targets.
  return {
    x: box.width >= 4 ? clamp(x, box.x + 2, box.x + box.width - 2) : cx,
    y: box.height >= 4 ? clamp(y, box.y + 2, box.y + box.height - 2) : cy,
  };
}

export interface Viewport { width: number; height: number; }

/**
 * Plan ambient / pre-challenge cursor activity: idle drift + a few non-goal moves within the viewport,
 * so a behavioral collector sees non-zero pointer entropy BEFORE the first goal action (the single
 * biggest reason a challenge/slider is shown to headless automation). Returns ~`ms` of samples.
 */
export function planAmbient(from: Point, vp: Viewport, p: Persona, ms: number, rng: Rng = Math.random): Step[] {
  const out: Step[] = [];
  let cur = from;
  let elapsed = 0;
  const budget = Math.max(200, ms);
  // keep motion inside a comfortable central band (people don't fling the cursor to the extremes)
  const bx0 = vp.width * 0.12, bx1 = vp.width * 0.88;
  const by0 = vp.height * 0.14, by1 = vp.height * 0.8;
  while (elapsed < budget && out.length < 4000) {
    const target = { x: lerp(bx0, bx1, rng()), y: lerp(by0, by1, rng()) };
    const seg = planMove(cur, target, p, { targetW: 80, rng });
    for (const s of seg) { out.push(s); elapsed += s.sleepMs; }
    // rest with a little drift between excursions (hand idling on the mouse)
    const restMs = lerp(120, 600, rng());
    const drift = { x: 0, y: 0 };
    const stepMs = 1000 / p.deviceHz;
    let held = 0;
    const tphase = rng() * 2 * Math.PI;
    while (held < restMs) {
      const k = stepMs / p.driftTau;
      drift.x += -k * drift.x + Math.sqrt(2 * k) * p.driftAmp * gaussFrom(rng);
      drift.y += -k * drift.y + Math.sqrt(2 * k) * p.driftAmp * gaussFrom(rng);
      const ph = tphase + (2 * Math.PI * p.tremorHz * held) / 1000;
      out.push({
        x: target.x + drift.x + p.tremorAmp * Math.sin(ph),
        y: target.y + drift.y + p.tremorAmp * Math.sin(ph + Math.PI / 2),
        sleepMs: stepMs * lerp(0.9, 1.4, rng()),
      });
      held += stepMs; elapsed += stepMs;
    }
    cur = target;
  }
  return out;
}

// ------------------------------------------------------------------------------------------ wheel
/** One native wheel event: deltas to send, then sleep `sleepMs` before the next (0 after the last). */
export interface WheelEvent { dx: number; dy: number; sleepMs: number; }
/** A wheel detent, in px (Chrome: 100 per notch on Windows and Linux at 100% scale). */
export const WHEEL_NOTCH = 100;

/** Plan a wheel gesture as a stream of notches: one event per 100 px (so deltaY is a notch multiple,
 * 1–2 distinct values per gesture), log-normal gaps (median 47 ms, σ 0.5, clamp 16–300 ms), and the
 * remainder on the LAST event. Vertical events first, then horizontal ones. */
export function planWheel(dx: number, dy: number, rng: Rng = Math.random): WheelEvent[] {
  const out: WheelEvent[] = [];
  const axis = (total: number, vertical: boolean) => {
    if (!total) return;
    const n = Math.max(1, Math.round(Math.abs(total) / WHEEL_NOTCH));
    const sign = Math.sign(total);
    for (let i = 0; i < n; i++) {
      const d = i === n - 1 ? total - sign * WHEEL_NOTCH * (n - 1) : sign * WHEEL_NOTCH;
      out.push({ dx: vertical ? 0 : d, dy: vertical ? d : 0, sleepMs: clamp(logNormal(47, 0.5, rng), 16, 300) });
    }
  };
  axis(dy, true);
  axis(dx, false);
  if (out.length) out[out.length - 1].sleepMs = 0;
  return out;
}

// ----------------------------------------------------------------------------------------- typing
// Compact keyboard-adjacency map for realistic fat-finger typos.
const NEARBY: Record<string, string> = {
  a: "sqwz", b: "vghn", c: "xdfv", d: "sfecx", e: "wrsdf", f: "dgrtcv",
  g: "fhtyb", h: "gjybn", i: "ujko", j: "hkunm", k: "jloi", l: "kop",
  m: "njk", n: "bhjm", o: "iklp", p: "ol", q: "wa", r: "edft",
  s: "awedxz", t: "rfgy", u: "yhji", v: "cfgb", w: "qase", x: "zsdc",
  y: "tghu", z: "asx",
};
/** A plausible fat-finger neighbour of `ch` (case preserved); `ch` itself when it has none. */
export function nearbyKey(ch: string, rng: Rng = Math.random): string {
  const n = NEARBY[ch.toLowerCase()];
  if (!n) return ch;
  const w = n[Math.floor(rng() * n.length)];
  return ch === ch.toUpperCase() && ch !== ch.toLowerCase() ? w.toUpperCase() : w;
}

/** One keyboard event on a typing timeline (`at` = ms from the first event). */
export interface TypeEvent { at: number; kind: "down" | "up"; key: string; }

const SHIFT_SYMBOLS = '~!@#$%^&*()_+{}|:"<>?';
/** True for a character the US layout types with Shift held (uppercase letters and the shifted row). */
export function needsShift(key: string): boolean {
  return key.length === 1 && (/[A-Z]/.test(key) || SHIFT_SYMBOLS.includes(key));
}
const LEFT_HAND = "qwertasdfgzxcvb12345`~!@#$%";
const handOf = (k: string) => (LEFT_HAND.includes(k.toLowerCase()) ? 0 : 1);

/**
 * Plan typing `text` as key down/up events on ONE timeline (the caller plays it on the wall clock).
 *  - down-to-down gap: log-normal, median 155 ms × bigram factor (same hand 1.15, hand change 0.9,
 *    around a space 1.15) × the persona's `typeSpeed`, σ 0.55, clamp 45–2000 ms, plus a 6% chance of
 *    a 250–800 ms thinking pause;
 *  - dwell: `keyDwell` (log-normal, median ≈91 ms). A gap shorter than the previous key's dwell means
 *    the next key goes down BEFORE the previous one is up (rollover, ≈15–20% of pairs);
 *  - a 2% fat-finger typo (letter/digit) is typed, deleted with Backspace and retyped.
 * Ordering invariants: keydowns are strictly in text order whatever the overlap; a repeated key never
 * overlaps itself; a shifted character is bracketed by its own Shift down/up, and no other key is down
 * while Shift is held (so a lowercase key can never be turned into an uppercase one by rollover).
 */
export function planTyping(text: string, p: Persona, rng: Rng = Math.random, opts: { typoRate?: number } = {}): TypeEvent[] {
  const typoRate = opts.typoRate ?? 0.02;
  const keys: { k: string; extra: number }[] = [];
  for (const ch of Array.from(text)) {
    if (/[a-zA-Z0-9]/.test(ch) && rng() < typoRate) {
      keys.push({ k: nearbyKey(ch, rng), extra: 0 });
      keys.push({ k: "Backspace", extra: lerp(120, 300, rng()) });
      keys.push({ k: ch, extra: lerp(80, 200, rng()) });
    } else keys.push({ k: ch, extra: 0 });
  }
  const ev: TypeEvent[] = [];
  let lastDown = 0, lastUp = -1e9, shiftUntil = -1e9, prev: string | null = null;
  const keyUp = new Map<string, number>();   // when each key was last released
  for (const e of keys) {
    const hold = keyDwell(p, rng);
    let gap = 0;
    if (prev !== null) {
      const around = prev === " " || e.k === " ";
      const f = around ? 1.15 : prev === "Backspace" || e.k === "Backspace" ? 1 : handOf(prev) === handOf(e.k) ? 1.15 : 0.9;
      gap = clamp(logNormal(155 * f * (p.typeSpeed ?? 1.0), 0.55, rng), 45, 2000) + e.extra;
      if (rng() < 0.06) gap += lerp(250, 800, rng());
    }
    let down = prev === null ? 0 : lastDown + gap;
    // a key cannot go down again before its OWN previous release (+15 ms), adjacent or not ("banana")
    const own = keyUp.get(e.k);
    if (own !== undefined) down = Math.max(down, own + 15);
    if (needsShift(e.k)) {
      const lead = clamp(logNormal(40, 0.4, rng), 15, 120);
      const sd = Math.max(down - lead, lastUp + 4, 0);   // Shift goes down only once every earlier key is up
      down = sd + lead;
      const up = down + hold;
      const sUp = up + clamp(logNormal(35, 0.5, rng), 8, 150);
      ev.push({ at: sd, kind: "down", key: "Shift" }, { at: down, kind: "down", key: e.k },
        { at: up, kind: "up", key: e.k }, { at: sUp, kind: "up", key: "Shift" });
      lastUp = sUp; shiftUntil = sUp; keyUp.set(e.k, up); keyUp.set("Shift", sUp);
    } else {
      down = Math.max(down, shiftUntil + 4);             // never down while a previous Shift is still held
      ev.push({ at: down, kind: "down", key: e.k }, { at: down + hold, kind: "up", key: e.k });
      lastUp = Math.max(lastUp, down + hold); keyUp.set(e.k, down + hold);
    }
    lastDown = down; prev = e.k;
  }
  return ev.map((v, i) => ({ v, i })).sort((a, b) => a.v.at - b.v.at || a.i - b.i).map((x) => x.v);
}
