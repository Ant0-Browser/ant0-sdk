"""Offline distribution + correctness checks for the humanize input model (mirrors
node/test/humanize-input.test.ts). Every run is seeded (mulberry32 + persona seeds), so the numbers are
deterministic; the bounds are tolerant around the human reference, not tight fits. Python paths are
statistically (not byte) identical to Node, so the bounds are the same tolerant ones."""

import math

from ant0browser._humanize import FRAME_MS, PlayClock, attach_humanize, play_steps, play_typing
from ant0browser._humanize_async import attach_humanize as attach_humanize_async
from ant0browser._humanize_async import play_steps as aplay_steps
from ant0browser._humanize_async import play_typing as aplay_typing
from ant0browser._motion import (
    click_hold, drag_dwell, key_dwell, make_persona, mulberry32, needs_shift, persona_rng,
    plan_move, plan_typing, plan_wheel,
)


def mean(a):
    return sum(a) / len(a)


def sd(a):
    m = mean(a)
    return math.sqrt(mean([(x - m) ** 2 for x in a]))


def q(a, f):
    return sorted(a)[min(len(a) - 1, int(math.floor(len(a) * f)))]


def median(a):
    return q(a, 0.5)


# ---- planMove: Fitts, path shape, overshoot ----------------------------------------------------------
_W = [18, 24, 40, 60, 90, 120]


def _runs():
    out = []
    for k in range(1200):
        p = make_persona("persona-" + str(k % 30))
        rng = mulberry32(k + 7)
        D = 120 + rng() * 700
        ang = rng() * 2 * math.pi
        w = _W[k % len(_W)]
        frm = (500.0, 400.0)
        to = (500 + D * math.cos(ang), 400 + D * math.sin(ang))
        steps = plan_move(frm, to, p, target_w=w, rng=rng)
        ux, uy = (to[0] - frm[0]) / D, (to[1] - frm[1]) / D
        t = ln = dev = 0.0
        along = -1e9
        px, py = frm
        for sx, sy, sl in steps:
            t += sl
            ln += math.hypot(sx - px, sy - py)
            px, py = sx, sy
            rx, ry = sx - frm[0], sy - frm[1]
            dev = max(dev, abs(-rx * uy + ry * ux))
            along = max(along, rx * ux + ry * uy)
        out.append({"id": math.log2(D / w + 1), "mt": t, "straight": D / ln, "dev": dev / D, "over": along - D})
    return out


RUNS = _runs()


def test_movement_time_follows_fitts_with_human_like_intercept_slope_and_fit():
    x = [r["id"] for r in RUNS]
    y = [r["mt"] for r in RUNS]
    mx, my = mean(x), mean(y)
    sxy = sum((a - mx) * (b - my) for a, b in zip(x, y))
    sxx = sum((a - mx) ** 2 for a in x)
    syy = sum((b - my) ** 2 for b in y)
    b = sxy / sxx
    a = my - b * mx
    r2 = sxy * sxy / (sxx * syy)
    assert r2 > 0.4
    assert 100 < a < 320
    assert 110 < b < 210


def test_paths_are_curved():
    assert 0.9 < mean([r["straight"] for r in RUNS]) < 0.96
    assert 0.06 < median([r["dev"] for r in RUNS]) < 0.14


def test_overshoots_by_more_than_3px_in_about_28_percent_of_reaches():
    rate = sum(1 for r in RUNS if r["over"] > 3) / len(RUNS)
    assert 0.18 < rate < 0.4


def test_smaller_target_takes_longer_at_equal_distance():
    p = make_persona("w")

    def mt(w):
        return mean([sum(s[2] for s in plan_move((100, 100), (700, 140), p, target_w=w, rng=mulberry32(k)))
                     for k in range(40)])
    assert mt(14) > mt(160) * 1.25


def test_plan_move_is_deterministic_and_lands_exactly():
    def plan(seed, rs):
        return plan_move((10, 10), (600, 300), make_persona(seed), target_w=30, rng=mulberry32(rs))
    a, b, c = plan("s", 5), plan("s", 5), plan("t", 5)
    assert a == b
    assert a != c
    assert a[-1][:2] == (600, 300)


def test_persona_new_fields_are_drawn_last_so_existing_seeds_keep_earlier_values():
    p = make_persona("holds")
    r = mulberry32(p.seed)
    lerp = lambda a, b, t: a + (b - a) * t
    assert p.device_hz == math.floor(lerp(110, 155, r()) + 0.5)
    assert p.tremor_hz == lerp(8, 12, r())
    for _ in range(4):
        r()                                    # tremor_amp, drift_amp, drift_tau, jitter
    assert p.fitts_a == lerp(90, 150, r())
    assert p.fitts_b == lerp(120, 190, r())
    assert p.primary_frac == lerp(0.84, 0.94, r())
    assert p.overshoot == lerp(0.03, 0.08, r())
    if not r() < 0.15:
        r()                                    # short-circuit ternary: the 2nd draw only when the 1st fails
    assert p.approach_bias == (r() - 0.5) * 0.5
    assert p.type_speed == lerp(0.8, 1.3, r())
    assert p.overshoot_prob == lerp(0.2, 0.36, r())
    assert 0.8 <= p.type_speed <= 1.3 and 0.2 <= p.overshoot_prob <= 0.36
    assert persona_rng(p)() == mulberry32((p.seed ^ 0x5BD1E995) & 0xFFFFFFFF)()


# ---- holds ------------------------------------------------------------------------------------------
def test_click_hold_log_normal_long_tail():
    p = make_persona("holds")
    h = [click_hold(p, mulberry32(i)) for i in range(4000)]
    assert 95 < median(h) < 125
    assert sd(h) > 45
    assert 190 < q(h, 0.95) < 290
    assert min(h) >= 45 and max(h) <= 400


def test_key_dwell_log_normal():
    p = make_persona("holds")
    h = [key_dwell(p, mulberry32(i)) for i in range(4000)]
    assert 82 < median(h) < 100
    assert 42 < q(h, 0.05) < 68
    assert 135 < q(h, 0.95) < 200


def test_drag_dwell_log_normal_floor_kept_tail_may_pass_window():
    p = make_persona("holds")
    d = [drag_dwell(p, mulberry32(i)) for i in range(2000)]
    g = [x[0] for x in d]
    assert min(g) >= p.grab_min_ms
    assert max(g) <= p.grab_max_ms * 1.6
    assert 190 < median(g) < 245
    assert min(x[1] for x in d) >= p.release_min_ms


# ---- planWheel --------------------------------------------------------------------------------------
def test_wheel_400px_is_four_events_of_100_with_47ms_gaps():
    gaps = []
    for k in range(300):
        ev = plan_wheel(0, 400, mulberry32(k))
        assert len(ev) == 4
        assert {e.dy for e in ev} == {100}
        assert all(e.dx == 0 for e in ev)
        assert ev[3].sleep_ms == 0
        gaps += [e.sleep_ms for e in ev[:3]]
    assert 40 < median(gaps) < 56
    assert min(gaps) >= 16 and max(gaps) <= 300


def test_wheel_remainder_total_and_directions():
    assert [e.dy for e in plan_wheel(0, 450, mulberry32(1))] == [100, 100, 100, 100, 50]
    ev = plan_wheel(0, -730, mulberry32(2))
    assert sum(e.dy for e in ev) == -730
    assert all(e.dy <= -30 for e in ev)
    assert [e.dx for e in plan_wheel(-240, 0, mulberry32(3))] == [-100, -140]
    one = plan_wheel(0, 30, mulberry32(4))
    assert [(e.dx, e.dy, e.sleep_ms) for e in one] == [(0, 30, 0)]
    assert plan_wheel(0, 0) == []
    assert len({e.dy for e in plan_wheel(0, 1000, mulberry32(5))}) <= 2


def test_wheel_is_deterministic():
    assert plan_wheel(0, 800, mulberry32(9)) == plan_wheel(0, 800, mulberry32(9))


# ---- typing -----------------------------------------------------------------------------------------
SAMPLE = "The quick brown Fox jumps over the lazy dog, then asks: Why? It's 42 degrees today and we should go outside."


def key_spans(ev):
    spans, open_ = [], {}
    for e in ev:
        if e.key == "Shift":
            continue
        if e.kind == "down":
            spans.append({"d": e.at, "u": math.nan, "k": e.key})
            open_.setdefault(e.key, []).append(len(spans) - 1)
        else:
            spans[open_[e.key].pop(0)]["u"] = e.at
    return spans


def _timeline_stats():
    dd, flight, dwell = [], [], []
    for k in range(200):
        sp = key_spans(plan_typing(SAMPLE, make_persona("u" + str(k % 20)), mulberry32(k), typo_rate=0))
        for i in range(1, len(sp)):
            dd.append(sp[i]["d"] - sp[i - 1]["d"])
            flight.append(sp[i]["d"] - sp[i - 1]["u"])
        dwell += [s["u"] - s["d"] for s in sp]
    return dd, flight, dwell


DD, FLIGHT, DWELL = _timeline_stats()


def test_inter_key_median_with_wide_spread():
    assert 150 < median(DD) < 205
    assert sd(DD) > 130
    assert q(DD, 0.95) > 400


def test_about_17_percent_of_key_pairs_overlap():
    rate = sum(1 for f in FLIGHT if f < 0) / len(FLIGHT)
    assert 0.09 < rate < 0.26


def test_typing_dwell_median():
    assert 80 < median(DWELL) < 102


def test_typing_speed_is_a_per_identity_trait():
    def m(seed):
        out = []
        for k in range(60):
            sp = key_spans(plan_typing(SAMPLE, make_persona(seed), mulberry32(k), typo_rate=0))
            out.append((sp[-1]["d"] - sp[0]["d"]) / (len(sp) - 1))
        return mean(out)
    ms = [m(s) for s in "abcdef"]
    assert max(ms) / min(ms) > 1.1
    assert m("a") == m("a")


def test_typing_is_deterministic_under_the_seed():
    def plan(seed):
        return plan_typing(SAMPLE, make_persona("z"), mulberry32(seed))
    assert plan(3) == plan(3)
    assert plan(3) != plan(4)


# A model of Playwright's keyboard (US layout): Shift tracked as a modifier, and a held Shift turns a
# base key into its shifted character (a->A, 1->!). Records what would be typed.
_SHIFTED = {"1": "!", "2": "@", "3": "#", "4": "$", "5": "%", "6": "^", "7": "&", "8": "*", "9": "(",
            "0": ")", "-": "_", ";": ":", "'": '"', ",": "<", ".": ">", "/": "?"}


class FakeKeyboard:
    def __init__(self):
        self.log, self.down_keys, self.typed = [], set(), ""

    def down(self, k):
        if k not in ("Shift", "Backspace") and (len(k) != 1 or k == "é"):
            raise RuntimeError("Unknown key")   # before any state change, as Playwright
        self.down_keys.add(k)
        self.log.append("d:" + k)
        if k == "Shift":
            return
        if k == "Backspace":
            self.typed = self.typed[:-1]
            return
        if "Shift" in self.down_keys:
            self.typed += k.upper() if k.islower() and k.isascii() else _SHIFTED.get(k, k)
        else:
            self.typed += k

    def up(self, k):
        self.down_keys.discard(k)
        self.log.append("u:" + k)

    def type(self, t):
        self.typed += t
        self.log.append("t:" + t)


class AFakeKeyboard(FakeKeyboard):
    async def down(self, k):
        return FakeKeyboard.down(self, k)

    async def up(self, k):
        return FakeKeyboard.up(self, k)

    async def type(self, t):
        return FakeKeyboard.type(self, t)


def _no_wait():
    return PlayClock(lambda: 0, lambda ms: None)


async def _ano_sleep(ms):
    return None


def _ano_wait():
    return PlayClock(lambda: 0, _ano_sleep)


TEXTS = [SAMPLE, "ABC def GHI jkl", 'Hello, World! (Test) #1 @home 50% & more_stuff: "quoted" ?',
         "aaaa bbbb  zzzz", "AaAaBb"]


def play(ev, kb=None):
    kb = kb or FakeKeyboard()
    play_typing(ev, kb.down, kb.up, kb.type, _no_wait())
    return kb


async def aplay(ev, kb=None):
    kb = kb or AFakeKeyboard()
    await aplay_typing(ev, kb.down, kb.up, kb.type, _ano_wait())
    return kb


def test_types_exactly_the_requested_text_for_every_seed():
    for t in TEXTS:
        for k in range(30):
            kb = play(plan_typing(t, make_persona("p" + str(k)), mulberry32(k), typo_rate=0))
            assert kb.typed == t
            assert len(kb.down_keys) == 0


async def test_async_types_exactly_the_requested_text():
    for t in TEXTS:
        for k in range(10):
            kb = await aplay(plan_typing(t, make_persona("p" + str(k)), mulberry32(k), typo_rate=0))
            assert kb.typed == t
            assert len(kb.down_keys) == 0


def test_types_requested_text_even_with_typos():
    for k in range(40):
        kb = play(plan_typing(SAMPLE, make_persona("ty" + str(k)), mulberry32(k), typo_rate=0.15))
        assert kb.typed == SAMPLE


def test_keydowns_in_text_order_and_overlap_never_reorders():
    for k in range(60):
        ev = plan_typing(SAMPLE, make_persona("o" + str(k)), mulberry32(k), typo_rate=0)
        downs = "".join(e.key for e in ev if e.kind == "down" and e.key != "Shift")
        assert downs == SAMPLE
        for i in range(1, len(ev)):
            assert ev[i].at >= ev[i - 1].at
        sp = key_spans(ev)
        assert any(i > 0 and s["d"] < sp[i - 1]["u"] for i, s in enumerate(sp))   # overlap does occur


def test_a_repeated_key_never_overlaps_itself():
    for k in range(50):
        sp = key_spans(plan_typing("aaaa  bbbb", make_persona("r" + str(k)), mulberry32(k), typo_rate=0))
        for i in range(1, len(sp)):
            if sp[i]["k"] == sp[i - 1]["k"]:
                assert sp[i]["d"] > sp[i - 1]["u"]


def test_shift_brackets_each_shifted_char_and_nothing_else_is_down_while_held():
    for k in range(60):
        ev = plan_typing(TEXTS[2] + TEXTS[1], make_persona("m" + str(k)), mulberry32(k), typo_rate=0.05)
        held, shift = set(), False
        for e in ev:
            if e.key == "Shift":
                if e.kind == "down":
                    assert len(held) == 0
                    shift = True
                else:
                    shift = False
                continue
            if e.kind == "down":
                assert needs_shift(e.key) == shift
                held.add(e.key)
            else:
                held.discard(e.key)
            if shift and e.kind == "down":
                assert len(held) == 1
        assert shift is False


def test_falls_back_to_type_for_unmapped_key_and_releases_everything():
    kb = play(plan_typing("aéb", make_persona("fb"), mulberry32(1), typo_rate=0))
    assert kb.typed == "aéb"
    assert "t:é" in kb.log
    assert "u:é" not in kb.log
    assert len(kb.down_keys) == 0


async def test_async_falls_back_to_type_for_unmapped_key():
    kb = await aplay(plan_typing("aéb", make_persona("fb"), mulberry32(1), typo_rate=0))
    assert kb.typed == "aéb"
    assert "t:é" in kb.log and "u:é" not in kb.log
    assert len(kb.down_keys) == 0


def test_releases_held_keys_if_playback_is_cut_short():
    kb = FakeKeyboard()
    ev = plan_typing("Hi", make_persona("cut"), mulberry32(2), typo_rate=0)
    play(ev[:3], kb)
    assert len(kb.down_keys) == 0


def test_releases_held_keys_when_playback_raises():
    kb = FakeKeyboard()
    ev = plan_typing("Hi", make_persona("cut"), mulberry32(2), typo_rate=0)
    ticks = {"n": 0}

    def sleep(ms):
        ticks["n"] += 1
        if ticks["n"] == 3:
            raise KeyboardInterrupt()
    clock = PlayClock(lambda: 0, sleep)
    try:
        play_typing(ev, kb.down, kb.up, kb.type, clock)
    except KeyboardInterrupt:
        pass
    assert len(kb.down_keys) == 0


# ---- wall-clock playback ----------------------------------------------------------------------------
def _mk(ack):
    t = {"v": 0.0}
    calls = []

    def sleep(ms):
        t["v"] += ms

    def move(s):
        calls.append(s[0])
        t["v"] += ack
    return PlayClock(lambda: t["v"], sleep), calls, move, (lambda: t["v"])


def _plan(n, dt):
    return [(float(i), 0.0, dt) for i in range(n)]


def test_slow_ack_no_longer_stretches_the_plan():
    clock, calls, move, time_ = _mk(16.7)
    sent = play_steps(_plan(100, 7.7), move, clock)
    assert calls[-1] == 99
    assert sent < 60
    assert 770 * 0.95 < time_() < 770 * 1.1 + 20


def _paced(ack, n=100, dt=7.7):
    t = {"v": 0.0}
    at, xs = [], []

    def sleep(ms):
        t["v"] += ms

    def move(s):
        at.append(t["v"])
        xs.append(s[0])
        t["v"] += ack
    play_steps(_plan(n, dt), move, PlayClock(lambda: t["v"], sleep))
    return at, xs, t["v"]


def test_frame_pacing_fast_ack_gives_frame_cadence():
    at, xs, total = _paced(0.5)
    assert FRAME_MS == 16
    assert all(b - a >= FRAME_MS - 1e-9 for a, b in zip(at, at[1:]))
    assert xs[-1] == 99
    assert (at[-1] - at[0]) / (len(at) - 1) < FRAME_MS + 4
    assert total < 770 + FRAME_MS + 1


def test_frame_pacing_slow_dispatcher_skips_and_stays_near_plan():
    at, xs, total = _paced(30)
    assert xs[-1] == 99 and len(xs) < 40
    assert all(b - a >= FRAME_MS for a, b in zip(at, at[1:]))
    assert total < 770 + 30 + 30 + 1


def test_always_lands_on_last_sample_and_tolerates_empty_or_aborting_plans():
    clock, calls, move, _ = _mk(200)
    play_steps(_plan(20, 5), move, clock)
    assert calls[-1] == 19
    assert play_steps([], move, clock) == 0
    n = {"v": 0}

    def bad(_s):
        n["v"] += 1
        if n["v"] == 3:
            raise RuntimeError("detached")
    play_steps(_plan(10, 5), bad, _mk(1)[0])
    assert n["v"] == 3


async def test_async_playback_is_wall_clock_too():
    t = {"v": 0.0}
    calls = []

    async def sleep(ms):
        t["v"] += ms

    async def move(s):
        calls.append(s[0])
        t["v"] += 16.7
    clock = PlayClock(lambda: t["v"], sleep)
    sent = await aplay_steps(_plan(100, 7.7), move, clock)
    assert calls[-1] == 99 and sent < 60
    assert 770 * 0.95 < t["v"] < 770 * 1.1 + 20
    assert await aplay_steps([], move, clock) == 0


async def test_async_frame_pacing():
    t = {"v": 0.0}
    at, xs = [], []

    async def sleep(ms):
        t["v"] += ms

    async def move(s):
        at.append(t["v"])
        xs.append(s[0])
        t["v"] += 0.5
    await aplay_steps(_plan(100, 7.7), move, PlayClock(lambda: t["v"], sleep))
    assert xs[-1] == 99
    assert all(b - a >= FRAME_MS - 1e-9 for a, b in zip(at, at[1:]))


# ---- the attached humanizers: wheel notches, shifted typing, persona rng ---------------------------
class _Mouse:
    def __init__(self):
        self.moves, self.clicks, self.wheels = [], [], []

    def move(self, x, y, **kw):
        self.moves.append((x, y))

    def click(self, x, y, **kw):
        self.clicks.append((x, y, kw))

    def wheel(self, dx, dy):
        self.wheels.append((dx, dy))


class _Page:
    def __init__(self, kb, mouse):
        self.mouse, self.keyboard = mouse, kb
        self.viewport_size = {"width": 1280, "height": 800}
        self.main_frame = object()

    def on(self, *a, **k):
        pass

    def evaluate(self, *a, **k):
        return None

    def type(self, *a, **k):
        pass

    fill = press = dblclick = click = hover = type


class _AMouse(_Mouse):
    async def move(self, x, y, **kw):
        _Mouse.move(self, x, y)

    async def click(self, x, y, **kw):
        _Mouse.click(self, x, y, **kw)

    async def wheel(self, dx, dy):
        _Mouse.wheel(self, dx, dy)


class _APage(_Page):
    async def evaluate(self, *a, **k):
        return None

    async def type(self, *a, **k):
        pass

    fill = press = dblclick = click = hover = type


def test_sync_attached_wheel_is_notches_and_typing_is_shifted(monkeypatch):
    import ant0browser._humanize as h
    monkeypatch.setattr(h.time, "sleep", lambda s: None)
    kb = FakeKeyboard()
    kb.press = lambda *a, **k: None
    page = _Page(kb, _Mouse())
    attach_humanize(None, page, humanize=True, seed="seed-x")
    page.mouse.wheel(0, 400)
    assert page.mouse.wheels == [(0, 100)] * 4
    page.keyboard.type("Hi, Bob 5!")
    assert kb.typed == "Hi, Bob 5!"
    assert "d:Shift" in kb.log and len(kb.down_keys) == 0


async def test_async_attached_wheel_is_notches_and_typing_is_shifted(monkeypatch):
    import ant0browser._humanize_async as ha

    async def nosleep(s):
        return None
    monkeypatch.setattr(ha.asyncio, "sleep", nosleep)
    kb = AFakeKeyboard()

    async def press(*a, **k):
        return None
    kb.press = press
    page = _APage(kb, _AMouse())
    await attach_humanize_async(None, page, humanize=True, seed="seed-x")
    await page.mouse.wheel(0, 400)
    assert page.mouse.wheels == [(0, 100)] * 4
    await page.keyboard.type("Hi, Bob 5!")
    assert kb.typed == "Hi, Bob 5!"
    assert "d:Shift" in kb.log and len(kb.down_keys) == 0


# --- live stream is unseeded per page; persona traits stay seeded --------------------------------
def test_same_profile_two_pages_same_traits_different_typing_timeline():
    pages = []
    for _ in range(2):
        kb = FakeKeyboard()
        kb.press = lambda *a, **k: None
        page = _Page(kb, _Mouse())
        attach_humanize(None, page, humanize=True, seed="profile-1")
        pages.append(page)
    a, b = pages
    assert a._ant0browser_persona == b._ant0browser_persona == make_persona("profile-1")
    ta = plan_typing("hello world, same script", a._ant0browser_persona, a._ant0browser_rng)
    tb = plan_typing("hello world, same script", b._ant0browser_persona, b._ant0browser_rng)
    assert [e.at for e in ta] != [e.at for e in tb]


def test_injected_rng_hook_keeps_playback_deterministic():
    pages = []
    for _ in range(2):
        kb = FakeKeyboard()
        kb.press = lambda *a, **k: None
        page = _Page(kb, _Mouse())
        attach_humanize(None, page, humanize=True, seed="p", rng=mulberry32(7))
        pages.append(page)
    a, b = pages
    assert plan_typing("abc def", a._ant0browser_persona, a._ant0browser_rng) == \
        plan_typing("abc def", b._ant0browser_persona, b._ant0browser_rng)


def test_no_key_goes_down_while_it_is_still_held():
    p = make_persona("k")
    for text in ("banana", "aaa bab", "abababab", "Banana Bandana"):
        for seed in range(1, 3001):
            last_up, down = {}, set()
            for e in plan_typing(text, p, mulberry32(seed), typo_rate=0):
                if e.kind == "down":
                    assert e.key not in down, (text, seed, e.key)
                    down.add(e.key)
                    if e.key in last_up:
                        assert e.at >= last_up[e.key] + 15 - 1e-9
                else:
                    down.discard(e.key)
                    last_up[e.key] = e.at
