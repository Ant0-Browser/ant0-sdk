"""Human motion core (Python) — the trajectory/timing model shared by the sync and async humanizers.

Faithful port of the Node SDK's ``src/motion.ts``. PURE (no Playwright, no I/O): given a start point,
a target and a seeded :class:`Persona`, it returns a list of ``Step``s (absolute cursor coordinates +
a post-step sleep in ms) that the wrapper walks with the engine's NATIVE mouse.move + an off-protocol
sleep. Keeping the math here unifies sync/async (and mirrors Node) so they can't drift, and makes it
unit-testable offline. See ``motion.ts`` for the full modelling rationale (minimum-jerk submovements,
Fitts duration, colored noise, seeded persona, endpoint dwells).

The RNG (mulberry32 + FNV-1a seed hash) is bit-identical to the Node version, so the seed→persona map
is the SAME across both SDKs (a fingerprint gets one motor identity regardless of language). Trajectory
sampling uses transcendental functions (sqrt/log/sin/cos) whose last-ULP results can differ between V8
and CPython, so per-sample paths are statistically — not byte — identical across languages.
"""

from __future__ import annotations

import math
import os
import random
from dataclasses import dataclass
from typing import Callable, Optional, Union

Rng = Callable[[], float]

_MASK = 0xFFFFFFFF


def _imul(a: int, b: int) -> int:
    """Emulate JS Math.imul: low 32 bits of the product (unsigned representation)."""
    return ((a & _MASK) * (b & _MASK)) & _MASK


def mulberry32(seed_int: int) -> Rng:
    """Deterministic 0..1 RNG, bit-identical to the Node mulberry32 (unsigned-32 arithmetic)."""
    state = seed_int & _MASK

    def rng() -> float:
        nonlocal state
        state = (state + 0x6D2B79F5) & _MASK
        a = state
        t = _imul(a ^ (a >> 15), 1 | a)
        t = ((t + _imul(t ^ (t >> 7), 61 | t)) & _MASK) ^ t
        t &= _MASK
        return ((t ^ (t >> 14)) & _MASK) / 4294967296.0

    return rng


def _js_round(x: float) -> int:
    """JS Math.round: round half toward +infinity (floor(x+0.5)), not Python's banker's rounding."""
    return math.floor(x + 0.5)


def hash_seed(seed: Optional[Union[str, int, float]]) -> int:
    """FNV-1a (string) / knuth-multiplicative (number) hash to a 32-bit int, matching Node hashSeed."""
    if seed is None:
        return int(random.random() * 0xFFFFFFFF) & _MASK
    if isinstance(seed, (int, float)) and not isinstance(seed, bool) and math.isfinite(seed):
        # Multiply in IEEE double (like JS) then ToUint32 — an exact big-int multiply would diverge.
        return int(float(abs(seed)) * 2654435761.0) & _MASK
    s = str(seed)
    h = 0x811C9DC5
    for ch in s:
        h ^= ord(ch) & 0xFFFF   # match JS charCodeAt (full UTF-16 code unit), not just the low byte
        h = _imul(h, 0x01000193)
    return h & _MASK


def gauss_from(rng: Rng) -> float:
    """Standard-normal sample (Box–Muller) from a given RNG."""
    u = 0.0
    v = 0.0
    while u == 0.0:
        u = rng()
    while v == 0.0:
        v = rng()
    return math.sqrt(-2.0 * math.log(u)) * math.cos(2.0 * math.pi * v)


def _lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


@dataclass
class Persona:
    """The per-identity motor signature (see motion.ts for field semantics/ranges)."""

    seed: int
    device_hz: float
    tremor_hz: float
    tremor_amp: float
    drift_amp: float
    drift_tau: float
    jitter: float
    fitts_a: float
    fitts_b: float
    primary_frac: float
    overshoot: float
    max_corrections: int
    approach_bias: float
    grab_min_ms: float = 130.0
    grab_max_ms: float = 360.0
    release_min_ms: float = 90.0
    release_max_ms: float = 230.0
    # click press-hold (mousedown->mouseup) and per-key dwell (keydown->keyup) windows, ms.
    click_hold_min_ms: float = 60.0
    click_hold_max_ms: float = 150.0
    key_dwell_min_ms: float = 45.0
    key_dwell_max_ms: float = 120.0
    # Per-identity typing speed multiplier on the down-to-down gap (0.8 fast ... 1.3 slow) and the chance
    # (0.2-0.36) that a reach of D >= 40 px overshoots the target and comes back. Drawn LAST in
    # make_persona so every earlier field keeps its value for an existing seed.
    type_speed: float = 1.0
    overshoot_prob: float = 0.28


def make_persona(seed: Optional[Union[str, int, float]] = None) -> Persona:
    """Derive a stable motor persona from a fingerprint seed (random when unseeded).

    The RNG draw ORDER mirrors motion.ts exactly (including the short-circuit in the max-corrections
    ternary) so the seed→persona mapping is identical across the two SDKs."""
    seed_int = hash_seed(seed)
    r = mulberry32(seed_int)
    device_hz = _js_round(_lerp(110, 155, r()))
    tremor_hz = _lerp(8, 12, r())
    tremor_amp = _lerp(0.12, 0.5, r())
    drift_amp = _lerp(0.1, 0.4, r())
    drift_tau = _lerp(60, 160, r())
    jitter = _lerp(0.25, 0.7, r())
    fitts_a = _lerp(90, 150, r())
    fitts_b = _lerp(120, 190, r())
    primary_frac = _lerp(0.84, 0.94, r())
    overshoot = _lerp(0.03, 0.08, r())
    # short-circuit ternary: r() < 0.15 ? 3 : (r() < 0.6 ? 2 : 1) — second draw only when first fails
    if r() < 0.15:
        max_corrections = 3
    else:
        max_corrections = 2 if r() < 0.6 else 1
    approach_bias = (r() - 0.5) * 0.5
    # drawn LAST so every field above keeps its value for an existing seed
    type_speed = _lerp(0.8, 1.3, r())
    overshoot_prob = _lerp(0.2, 0.36, r())
    return Persona(
        seed=seed_int, device_hz=device_hz, tremor_hz=tremor_hz, tremor_amp=tremor_amp,
        drift_amp=drift_amp, drift_tau=drift_tau, jitter=jitter, fitts_a=fitts_a, fitts_b=fitts_b,
        primary_frac=primary_frac, overshoot=overshoot, max_corrections=max_corrections,
        approach_bias=approach_bias, type_speed=type_speed, overshoot_prob=overshoot_prob,
    )


def persona_rng(p: Persona) -> Rng:
    """The persona-seeded stream every drawn quantity in the humanize path uses: mulberry32(seed ^ 0x5bd1e995)."""
    return mulberry32((p.seed ^ 0x5BD1E995) & _MASK)


def live_rng() -> Rng:
    """The LIVE input stream: mulberry32 seeded from OS randomness (``os.urandom``), so playback
    differs on every page/launch even for the same profile. Persona traits stay seeded (make_persona)."""
    return mulberry32(int.from_bytes(os.urandom(4), "little"))


def log_normal(median: float, sigma: float, rng: Optional[Rng] = None) -> float:
    """Log-normal sample: ``median * exp(sigma * z)``."""
    if rng is None:
        rng = random.random
    return median * math.exp(sigma * gauss_from(rng))


# A Step is (x, y, sleep_ms): move the cursor to (x, y), then sleep sleep_ms before the next.
Step = "tuple[float, float, float]"


def min_jerk(tau: float) -> float:
    """Minimum-jerk easing s(τ)=10τ³−15τ⁴+6τ⁵ (speed 30τ²(1−τ)²)."""
    t = _clamp(tau, 0.0, 1.0)
    return t * t * t * (10 + t * (-15 + 6 * t))


def _bez(p0: float, c1: float, c2: float, p1: float, e: float) -> float:
    m = 1 - e
    return m * m * m * p0 + 3 * m * m * e * c1 + 3 * m * e * e * c2 + e * e * e * p1


def _log2(x: float) -> float:
    return math.log(x) / math.log(2.0)


def _sample_submove(out, a, b, dur_ms, p: Persona, rng: Rng, t0, drift, jit, tremor_phase, land):
    """Sample ONE min-jerk submovement a→b along a slightly bowed path with colored noise. Appends
    (x, y, sleep_ms) tuples to ``out``. Returns the absolute clock (ms) at the end."""
    ax, ay = a
    bx, by = b
    dx, dy = bx - ax, by - ay
    dist = math.hypot(dx, dy) or 1e-6
    step_ms = 1000.0 / p.device_hz
    # Cap the sample count so a very long move can't emit thousands of steps (defends the Fitts cap).
    n = int(min(180, max(4, round(dur_ms / step_ms))))
    nx, ny = -dy / dist, dx / dist
    bow_sign = 1 if p.approach_bias >= 0 else -1
    # Path bow: peak deviation from the chord is a log-normal fraction of the chord (median ~9.5%),
    # NOT capped at a fixed pixel length. The second control point carries a random share k2 of the
    # first one's offset (a cubic with offsets o1,o2 peaks at ~0.375*(o1+o2)); ``bow`` is solved to hit
    # the drawn peak.
    dev_frac = _clamp(log_normal(0.095, 0.5, rng), 0.015, 0.25)
    k2 = _lerp(0.3, 1.1, rng())
    bow = bow_sign * dev_frac * dist / (0.375 * (1 + k2))
    c1x, c1y = ax + dx * 0.33 + nx * bow, ay + dy * 0.33 + ny * bow
    c2x, c2y = ax + dx * 0.66 + nx * bow * k2, ay + dy * 0.66 + ny * bow * k2
    t = t0
    for i in range(1, n + 1):
        e = min_jerk(i / n)
        px = _bez(ax, c1x, c2x, bx, e)
        py = _bez(ay, c1y, c2y, by, e)
        last = i == n
        if not (last and land):
            k = step_ms / p.drift_tau
            drift[0] += -k * drift[0] + math.sqrt(2 * k) * p.drift_amp * gauss_from(rng)
            drift[1] += -k * drift[1] + math.sqrt(2 * k) * p.drift_amp * gauss_from(rng)
            # 8-12 Hz tremor: absolute-clock phase (continuous across submovements) + slow amplitude
            # breathing + a slightly DETUNED/phase-offset y axis (not a fixed-amplitude 90-deg-locked tone).
            t_amp = p.tremor_amp * (0.7 + 0.3 * math.sin((2 * math.pi * t) / 850.0 + tremor_phase))
            tr_x = t_amp * math.sin(tremor_phase + (2 * math.pi * p.tremor_hz * t) / 1000.0)
            tr_y = t_amp * math.sin(tremor_phase + 1.0 + (2 * math.pi * (p.tremor_hz * 0.93) * t) / 1000.0)
            # Sub-pixel jitter as a COLORED AR(1) process, not i.i.d. white noise (white noise adds a
            # fresh speed reversal every sample -> spurious "submovements" + flat noise spectrum).
            jit[0] = 0.7 * jit[0] + gauss_from(rng) * p.jitter * 0.22
            jit[1] = 0.7 * jit[1] + gauss_from(rng) * p.jitter * 0.22
            px += drift[0] + tr_x + jit[0]
            py += drift[1] + tr_y + jit[1]
        else:
            px, py = bx, by
        sleep_ms = step_ms * _lerp(0.88, 1.12, rng())
        out.append((px, py, sleep_ms))
        t += sleep_ms
    return t


def plan_move(frm, to, p: Persona, target_w: float = 24.0, settle: bool = False, rng: Optional[Rng] = None,
              target_h: Optional[float] = None):
    """Plan a free cursor move frm→to as a sum of minimum-jerk submovements (primary + corrections),
    Fitts-scaled duration and colored noise. Returns a list of (x, y, sleep_ms) tuples."""
    if rng is None:
        rng = random.random
    fx, fy = frm
    tx, ty = to
    w = max(6.0, target_w)
    h = max(6.0, target_h if target_h is not None else w)
    d = math.hypot(tx - fx, ty - fy)
    out: list = []
    if d < 1.5:
        out.append((tx, ty, 1000.0 / p.device_hz))
        return out

    idv = _log2(d / w + 1)
    # floor capped at the 1700ms ceiling so a very long move can't invert the clamp (lo > hi).
    mt_lo = min(1700.0, max(70.0, 40.0 + d * 0.6))
    mt = _clamp((p.fitts_a + p.fitts_b * idv) * _clamp(math.exp(0.14 * gauss_from(rng)), 0.7, 1.45), mt_lo, 1700.0)

    targets = []
    if d >= 40:
        # Most reaches stop short and home in (primary at ~0.84-0.94 of D, never past the target); a
        # share ``overshoot_prob`` fly PAST it by 2.5-7% of D (>= 4 px) and come back.
        ux, uy = (tx - fx) / d, (ty - fy) / d
        spread = min(16.0, d * p.overshoot)
        # Starting inside the target box there is nothing to overshoot; the draw is still consumed.
        inside = abs(tx - fx) <= w / 2 and abs(ty - fy) <= h / 2
        over = rng() < p.overshoot_prob and not inside
        if over:
            along = d + _clamp(d * _lerp(0.025, 0.07, rng()), 4.0, 36.0)
        else:
            along = _clamp(d * p.primary_frac + gauss_from(rng) * min(8.0, spread * 0.5), d * 0.6, d - 1.5)
        perp = gauss_from(rng) * spread * (0.5 if over else 1.0)
        targets.append((fx + ux * along - uy * perp, fy + uy * along + ux * perp))
        n_corr = 2 if rng() < 0.08 * p.max_corrections else 1
        cur = targets[0]
        for _ in range(n_corr):
            close = _lerp(0.55, 0.8, rng())
            nxt = (cur[0] + (tx - cur[0]) * close + gauss_from(rng) * 1.2,
                   cur[1] + (ty - cur[1]) * close + gauss_from(rng) * 1.2)
            targets.append(nxt)
            cur = nxt
    targets.append((tx, ty))

    # The motor re-planning gaps between submovements (40-120 ms) are part of the movement time, so
    # they are drawn first and the submovements share what is left (floor 0.55*mt).
    n_gaps = len(targets) - 1
    gaps = [_lerp(40, 120, rng()) for _ in range(n_gaps)]
    move_ms = max(mt * 0.55, mt - sum(gaps))
    seg_dur = []
    if len(targets) == 1:
        seg_dur.append(mt)
    else:
        seg_dur.append(move_ms * 0.78)
        rest = move_ms * 0.22
        for _ in range(n_gaps):
            seg_dur.append((rest / n_gaps) * _lerp(0.8, 1.2, rng()))

    drift = [0.0, 0.0]
    jit = [0.0, 0.0]
    tremor_phase = rng() * 2 * math.pi
    a = frm
    t = 0.0
    for s in range(len(targets)):
        b = targets[s]
        last = s == len(targets) - 1
        t = _sample_submove(out, a, b, max(20.0, seg_dur[s]), p, rng, t, drift, jit, tremor_phase, last and not settle)
        if not last and out:
            x, y, sl = out[-1]
            out[-1] = (x, y, sl + gaps[s])  # motor re-planning gap
        a = b

    if settle:
        jig = 1 + int(rng() * 2)
        for _ in range(jig):
            out.append((tx + gauss_from(rng) * 1.4, ty + gauss_from(rng) * 1.4, _lerp(30, 90, rng())))
        out.append((tx, ty, 1000.0 / p.device_hz))
    return out


def drag_dwell(p: Persona, rng: Optional[Rng] = None):
    """(grab_ms, release_ms) for a held-button drag: log-normal around the geometric middle of the
    persona window (sigma 0.3), clamped to [min, 1.6*max] so the tail can run past the window."""
    if rng is None:
        rng = random.random
    grab = _clamp(log_normal(math.sqrt(p.grab_min_ms * p.grab_max_ms), 0.3, rng), p.grab_min_ms, p.grab_max_ms * 1.6)
    rel = _clamp(log_normal(math.sqrt(p.release_min_ms * p.release_max_ms), 0.3, rng),
                 p.release_min_ms, p.release_max_ms * 1.6)
    return (grab, rel)


def click_hold(p: Persona, rng: Optional[Rng] = None) -> float:
    """A human mousedown->mouseup click hold (ms): log-normal 108*exp(0.45 z) clamped to 45-400."""
    return _clamp(log_normal(108.0, 0.45, rng), 45.0, 400.0)


def key_dwell(p: Persona, rng: Optional[Rng] = None) -> float:
    """A human per-key keydown->keyup dwell (ms): log-normal, median ~91, clamped to 40-400."""
    return _clamp(log_normal(91.0, 0.36, rng), 40.0, 400.0)


def click_point(box, frm, p: Persona, rng: Optional[Rng] = None):
    """A human click point inside ``box`` (dict with x/y/width/height): 2D gaussian toward center,
    nudged toward the approach side (undershoot), clamped a couple px inside the edges."""
    if rng is None:
        rng = random.random
    # Already resting inside the target (a mouse.move onto it, then a click): people click where the
    # cursor is instead of re-aiming within the box, with a small hand tremor of 1-3 px per axis so
    # repeated clicks on one box never hit one identical pixel. A tremor that would leave the 2 px
    # inset is reflected back inside; a result on the exact centre is nudged off it.
    if (box["width"] >= 4 and box["height"] >= 4
            and box["x"] + 2 <= frm[0] <= box["x"] + box["width"] - 2
            and box["y"] + 2 <= frm[1] <= box["y"] + box["height"] - 2):
        hix, hiy = box["x"] + box["width"] - 2, box["y"] + box["height"] - 2

        def jitter(v, lo, hi):
            mag = 1 + math.floor(rng() * 3)
            d = -1 if rng() < 0.5 else 1
            r = v + d * mag
            if r < lo or r > hi:
                r = v - d * mag
            return _clamp(r, lo, hi)

        x, y = jitter(frm[0], box["x"] + 2, hix), jitter(frm[1], box["y"] + 2, hiy)
        mx, my = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        if math.floor(x + 0.5) == math.floor(mx + 0.5) and math.floor(y + 0.5) == math.floor(my + 0.5):
            x = x + 1 if x + 1 <= hix else x - 1
        return (x, y)
    cx = box["x"] + box["width"] / 2
    cy = box["y"] + box["height"] / 2
    dx, dy = cx - frm[0], cy - frm[1]
    d = math.hypot(dx, dy) or 1.0
    ux, uy = -dx / d, -dy / d
    x = cx + ux * box["width"] * 0.12 + gauss_from(rng) * box["width"] * 0.16
    y = cy + uy * box["height"] * 0.12 + gauss_from(rng) * box["height"] * 0.16
    # For a box narrower/shorter than the 4px inset the clamp bounds invert (lo > hi) and would return
    # a point OUTSIDE the element — use the center for such tiny targets.
    return (_clamp(x, box["x"] + 2, box["x"] + box["width"] - 2) if box["width"] >= 4 else cx,
            _clamp(y, box["y"] + 2, box["y"] + box["height"] - 2) if box["height"] >= 4 else cy)


def plan_ambient(frm, viewport, p: Persona, ms: float, rng: Optional[Rng] = None):
    """Plan ambient / pre-challenge cursor activity (idle drift + non-goal moves within the viewport)
    so a behavioral collector sees non-zero pointer entropy before the first goal action. ~``ms`` long."""
    if rng is None:
        rng = random.random
    out: list = []
    cur = frm
    elapsed = 0.0
    budget = max(200.0, ms)
    vw, vh = viewport["width"], viewport["height"]
    bx0, bx1 = vw * 0.12, vw * 0.88
    by0, by1 = vh * 0.14, vh * 0.8
    while elapsed < budget and len(out) < 4000:
        target = (_lerp(bx0, bx1, rng()), _lerp(by0, by1, rng()))
        for s in plan_move(cur, target, p, target_w=80, rng=rng):
            out.append(s)
            elapsed += s[2]
        rest_ms = _lerp(120, 600, rng())
        drift = [0.0, 0.0]
        step_ms = 1000.0 / p.device_hz
        held = 0.0
        tphase = rng() * 2 * math.pi
        while held < rest_ms:
            k = step_ms / p.drift_tau
            drift[0] += -k * drift[0] + math.sqrt(2 * k) * p.drift_amp * gauss_from(rng)
            drift[1] += -k * drift[1] + math.sqrt(2 * k) * p.drift_amp * gauss_from(rng)
            ph = tphase + (2 * math.pi * p.tremor_hz * held) / 1000.0
            out.append((target[0] + drift[0] + p.tremor_amp * math.sin(ph),
                        target[1] + drift[1] + p.tremor_amp * math.sin(ph + math.pi / 2),
                        step_ms * _lerp(0.9, 1.4, rng())))
            held += step_ms
            elapsed += step_ms
        cur = target
    return out


# ------------------------------------------------------------------------------------------ wheel
WHEEL_NOTCH = 100  # a wheel detent in px (Chrome: 100 per notch on Windows and Linux at 100% scale)


@dataclass
class WheelEvent:
    """One native wheel event: deltas to send, then sleep ``sleep_ms`` before the next (0 after the last)."""

    dx: float
    dy: float
    sleep_ms: float


def plan_wheel(dx: float, dy: float, rng: Optional[Rng] = None):
    """Plan a wheel gesture as a stream of notches: one event per 100 px (so the delta is a notch
    multiple, 1-2 distinct values per gesture), log-normal gaps (median 47 ms, sigma 0.5, clamp
    16-300 ms) and the remainder on the LAST event. Vertical events first, then horizontal ones."""
    if rng is None:
        rng = random.random
    out: list = []

    def axis(total: float, vertical: bool) -> None:
        if not total:
            return
        n = max(1, _js_round(abs(total) / WHEEL_NOTCH))
        sign = 1 if total > 0 else -1
        for i in range(n):
            d = total - sign * WHEEL_NOTCH * (n - 1) if i == n - 1 else sign * WHEEL_NOTCH
            out.append(WheelEvent(0 if vertical else d, d if vertical else 0,
                                  _clamp(log_normal(47.0, 0.5, rng), 16.0, 300.0)))

    axis(dy, True)
    axis(dx, False)
    if out:
        out[-1].sleep_ms = 0
    return out


# ----------------------------------------------------------------------------------------- typing
# Compact keyboard-adjacency map for realistic fat-finger typos.
_NEARBY = {
    "a": "sqwz", "b": "vghn", "c": "xdfv", "d": "sfecx", "e": "wrsdf", "f": "dgrtcv",
    "g": "fhtyb", "h": "gjybn", "i": "ujko", "j": "hkunm", "k": "jloi", "l": "kop",
    "m": "njk", "n": "bhjm", "o": "iklp", "p": "ol", "q": "wa", "r": "edft",
    "s": "awedxz", "t": "rfgy", "u": "yhji", "v": "cfgb", "w": "qase", "x": "zsdc",
    "y": "tghu", "z": "asx",
}


def nearby_key(ch: str, rng: Optional[Rng] = None) -> str:
    """A plausible fat-finger neighbour of ``ch`` (case preserved); ``ch`` itself when it has none."""
    if rng is None:
        rng = random.random
    n = _NEARBY.get(ch.lower())
    if not n:
        return ch
    w = n[int(math.floor(rng() * len(n)))]
    return w.upper() if (ch == ch.upper() and ch != ch.lower()) else w


@dataclass
class TypeEvent:
    """One keyboard event on a typing timeline (``at`` = ms from the first event)."""

    at: float
    kind: str  # "down" | "up"
    key: str


_SHIFT_SYMBOLS = '~!@#$%^&*()_+{}|:"<>?'


def needs_shift(key: str) -> bool:
    """True for a character the US layout types with Shift held (uppercase letters and the shifted row)."""
    return len(key) == 1 and (("A" <= key <= "Z") or key in _SHIFT_SYMBOLS)


_LEFT_HAND = "qwertasdfgzxcvb12345`~!@#$%"


def _hand_of(k: str) -> int:
    return 0 if k.lower() in _LEFT_HAND else 1


def plan_typing(text: str, p: Persona, rng: Optional[Rng] = None, typo_rate: float = 0.02):
    """Plan typing ``text`` as key down/up events on ONE timeline (the caller plays it on the wall clock).

    * down-to-down gap: log-normal, median 155 ms x bigram factor (same hand 1.15, hand change 0.9,
      around a space 1.15, around Backspace 1) x the persona's ``type_speed``, sigma 0.55, clamp
      45-2000 ms, plus a 6% chance of a 250-800 ms thinking pause;
    * dwell: ``key_dwell`` (log-normal, median ~91 ms). A gap shorter than the previous key's dwell
      means the next key goes down BEFORE the previous one is up (rollover, ~15-20% of pairs);
    * a 2% fat-finger typo (letter/digit) is typed, deleted with Backspace and retyped.

    Ordering invariants: keydowns are strictly in text order whatever the overlap; a repeated key never
    overlaps itself; a shifted character is bracketed by its own Shift down/up, and no other key is down
    while Shift is held (a lowercase key can never be turned into an uppercase one by rollover)."""
    if rng is None:
        rng = random.random
    keys: list = []  # (key, extra_ms)
    for ch in text:
        if ch.isascii() and ch.isalnum() and rng() < typo_rate:
            keys.append((nearby_key(ch, rng), 0.0))
            keys.append(("Backspace", _lerp(120, 300, rng())))
            keys.append((ch, _lerp(80, 200, rng())))
        else:
            keys.append((ch, 0.0))
    ev: list = []
    last_down = 0.0
    last_up = -1e9
    shift_until = -1e9
    prev: Optional[str] = None
    key_up: dict = {}  # when each key was last released
    for k, extra in keys:
        hold = key_dwell(p, rng)
        gap = 0.0
        if prev is not None:
            around = prev == " " or k == " "
            if around:
                f = 1.15
            elif prev == "Backspace" or k == "Backspace":
                f = 1.0
            else:
                f = 1.15 if _hand_of(prev) == _hand_of(k) else 0.9
            gap = _clamp(log_normal(155.0 * f * p.type_speed, 0.55, rng), 45.0, 2000.0) + extra
            if rng() < 0.06:
                gap += _lerp(250, 800, rng())
        down = 0.0 if prev is None else last_down + gap
        # a key cannot go down again before its OWN previous release (+15 ms), adjacent or not ("banana")
        if k in key_up:
            down = max(down, key_up[k] + 15)
        if needs_shift(k):
            lead = _clamp(log_normal(40.0, 0.4, rng), 15.0, 120.0)
            sd = max(down - lead, last_up + 4, 0.0)  # Shift goes down only once every earlier key is up
            down = sd + lead
            up = down + hold
            s_up = up + _clamp(log_normal(35.0, 0.5, rng), 8.0, 150.0)
            ev.extend([TypeEvent(sd, "down", "Shift"), TypeEvent(down, "down", k),
                       TypeEvent(up, "up", k), TypeEvent(s_up, "up", "Shift")])
            last_up = s_up
            shift_until = s_up
            key_up[k] = up
            key_up["Shift"] = s_up
        else:
            down = max(down, shift_until + 4)  # never down while a previous Shift is still held
            ev.extend([TypeEvent(down, "down", k), TypeEvent(down + hold, "up", k)])
            last_up = max(last_up, down + hold)
            key_up[k] = down + hold
        last_down = down
        prev = k
    return sorted(ev, key=lambda e: e.at)  # stable: ties keep emission order
