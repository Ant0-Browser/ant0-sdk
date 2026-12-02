"""Offline Linux persona generation (ant0/persona-generate-linux/v1), schema 4.

Deterministic and identical to the Node SDK (sdk/node/src/linux-population.ts). Data comes only from
the generated table (``_linux_population_table``), the measured ``LINUX_VOICES`` and the fixed shape
constants below. The Windows generator (``population_model``) is not involved. Host-supplied surfaces
(gpu.webgl, gpu.webgpu, media.webrtc, media.decoding, appearance.system_colors) are never emitted.
"""

import hashlib
import json
import struct
from typing import Any, Dict, List, Optional

from ._linux_population_table import LINUX_TABLE_JSON
from ._speech_coherence import LINUX_VOICES
from .persona_profile_v4 import validate_persona_profile_v4
from .population_model import PopulationModelError, _Drbg, _key_bytes

LINUX_GENERATE_ALGORITHM = "ant0/persona-generate-linux/v1"
LINUX_GENERATOR_VERSION = "1.2.0"
_DOMAIN = b"ant0/persona-generate-linux/v1\0"
_SEED_ID_DOMAIN = b"ant0/persona-seed-id/v1"

#: Linux core families of the population model that render through the bundled font pack (sorted by code point).
LINUX_FONT_FAMILIES = (
    "Arial", "Arimo", "Courier New", "Cousine", "DejaVu Sans", "Times New Roman", "Tinos",
)

_TABLE: Optional[Dict[str, Any]] = None


def linux_gpu_surface() -> Optional[Dict[str, Any]]:
    """The GPU seam. Linux GPU strings are host-supplied until a generated Linux GPU exists; when this
    returns ``{"surface": ..., "requires": [...]}``, the generator adds ``surfaces.gpu`` and the
    matching ``requires`` entries."""
    return None


def _table() -> Dict[str, Any]:
    global _TABLE
    if _TABLE is None:
        _TABLE = json.loads(LINUX_TABLE_JSON)
    return _TABLE


def _frame(value: bytes) -> bytes:
    return struct.pack(">Q", len(value)) + value


def _pick(cell: List[List[int]], drbg: _Drbg) -> int:
    total = sum(weight for _, weight in cell)
    target = drbg.draw_u64() % total
    cumulative = 0
    for idx, weight in cell:
        cumulative += weight
        if target < cumulative:
            return idx
    return cell[-1][0]


def _key_part(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value) if isinstance(value, int) else repr(value) if isinstance(value, float) else str(value)


def _node(nodes: Dict[str, Any], name: str, ctx: Dict[str, Any], drbg: _Drbg) -> Any:
    n = nodes.get(name)
    if n is None:
        return None
    for level in n["levels"]:
        vals = [ctx.get(k) for k in level["key"]]
        if any(v is None for v in vals):
            continue
        cell = level["cells"].get("|".join(_key_part(v) for v in vals))
        if cell:
            return n["values"][_pick(cell, drbg)]
    return None


def _canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def _layout_id(n: Optional[Dict[str, Any]], kb: Dict[str, str]) -> str:
    want = _canonical(kb)
    if n and n.get("layout_ids"):
        for i, value in enumerate(n["values"]):
            if _canonical(value) == want and n["layout_ids"][i]:
                return n["layout_ids"][i]
    if kb.get("KeyQ") == "q" and kb.get("KeyY") == "y" and kb.get("KeyZ") == "z" and kb.get("KeyA") == "a":
        return "linux-us"
    return "linux-other-" + hashlib.sha256(want.encode("utf-8")).hexdigest()[:6]


def _avail_left(rest: Dict[str, Any]) -> int:
    """The work area's left edge. The model's work_rest rows include a captured secondary-screen offset
    (avail_left 1920 with no dock, dw 0), and its platform-level cell, the one any display without its
    own cell falls back to, draws it about 18 percent of the time. A work area that ends past the
    screen's own right edge (avail_left + avail_width > width, i.e. avail_left > dw) is not a work area
    of that screen, so it is clamped to the screen's origin on any screen width (a 2560x1080 screen
    too); a left dock (avail_left == dw) is kept. The cloud applies the same rule."""
    return 0 if rest["avail_left"] > rest["dw"] else rest["avail_left"]


def generate_linux_persona(identity_key: str, device_key: str) -> Dict[str, Any]:
    """Deterministically generate and validate one schema 4 Linux persona."""
    t = _table()
    seed = hashlib.sha256(
        _DOMAIN
        + _frame(_key_bytes(identity_key, "identity_key"))
        + _frame(_key_bytes(device_key, "device_key"))
        + _frame(t["model"]["version"].encode("utf-8"))
    ).digest()
    drbg = _Drbg(seed)
    L = t["linux"]
    W = t["borrowed_windows"]
    ctx: Dict[str, Any] = {"P": "linux", "brand": "chrome"}

    os_release = _node(L, "os_release", ctx, drbg)
    ctx["os_release"] = os_release
    _node(L, "platform_version", ctx, drbg)  # drawn, unused: Linux platform_version is ""
    ff = _node(L, "form_factor", ctx, drbg)
    ctx["ff"] = ff
    hc = _node(L, "hardware_concurrency", ctx, drbg)
    ctx["hc"] = hc
    dm = _node(W, "device_memory", {"P": "windows", "hc": hc, "ff": ff, "brand": "chrome"}, drbg)
    disp = _node(L, "display", ctx, drbg)
    if not disp:
        raise PopulationModelError("linux table produced no display")
    ctx["display"] = f"{_key_part(disp['width'])}x{_key_part(disp['height'])}@{_key_part(disp['device_pixel_ratio'])}"
    top = _node(L, "work_top", ctx, drbg)
    if top is None:
        top = 0
    rest = _node(L, "work_rest", ctx, drbg)
    if rest is None:
        rest = {"dw": 0, "dh_extra": 0, "avail_left": 0}
    gamut = _node(L, "color_gamut", ctx, drbg)
    ctx["gamut"] = gamut
    dr = _node(L, "dynamic_range", ctx, drbg)
    if dr is None:
        dr = "standard"
    inp = _node(L, "input", ctx, drbg)
    audio = _node(L, "audio", ctx, drbg)
    scheme = _node(L, "color_scheme", ctx, drbg)
    uach = _node(L, "ua_ch", ctx, drbg)
    heap = _node(W, "js_heap_size_limit", {"P": "windows", "hc": hc, "ff": ff, "brand": "chrome"}, drbg)
    sysf = _node(L, "system_fonts", ctx, drbg)
    kb = _node(L, "keyboard", ctx, drbg)
    bt = _node(L, "bluetooth_available", ctx, drbg)
    dnt = _node(L, "do_not_track", ctx, drbg)
    pdf = _node(L, "pdf_viewer_enabled", ctx, drbg)
    kinds = _node(L, "media_device_kinds", ctx, drbg)
    if kinds is None:
        kinds = []

    uach = uach or {}
    gpu = linux_gpu_surface()
    surfaces: Dict[str, Any] = {
        "navigator": {
            "platform": "Linux x86_64", "vendor": "Google Inc.", "product_sub": "20030107",
            "hardware_concurrency": hc, "device_memory_gb": dm, "js_heap_size_limit": heap,
            "pdf_viewer_enabled": bool(pdf) if pdf is not None else True,
            "do_not_track": "1" if dnt == "1" else None,
            "bluetooth_available": bt,
            "ua_ch": {
                "architecture": uach.get("architecture", "x86"), "bitness": uach.get("bitness", "64"),
                "wow64": uach.get("wow64", False), "form_factors": ["Desktop"],
            },
        },
        "display": {
            "width": disp["width"], "height": disp["height"],
            "avail_width": disp["width"] - rest["dw"],
            "avail_height": disp["height"] - (top + rest["dh_extra"]),
            "avail_left": _avail_left(rest), "avail_top": top,
            "color_depth": disp["color_depth"], "pixel_depth": disp["color_depth"],
            "device_pixel_ratio": disp["device_pixel_ratio"], "color_gamut": gamut, "dynamic_range": dr,
            "orientation": {
                "type": "landscape-primary" if disp["width"] >= disp["height"] else "portrait-primary",
                "angle": 0,
            },
        },
        "input": {**inp, "touch_events": inp["max_touch_points"] > 0} if inp else None,
        "appearance": {"color_scheme": scheme, **({"system_fonts": sysf} if sysf else {})},
        "fonts": {"families": list(LINUX_FONT_FAMILIES)},
        "speech": {
            "voices": [
                {"voice_uri": name, "name": name, "language": language, "local_service": False,
                 "default": is_default}
                for name, language, is_default in LINUX_VOICES
            ],
        },
        "audio": audio,
        "media": {
            "can_play_type": {"application/vnd.apple.mpegurl": ""},
            "devices": [{"kind": k, "label": "", "device_id": "", "group_id": ""} for k in kinds],
        },
        "battery": {"present": ff == "laptop", "charging": True, "level": 1, "charging_time_s": 0,
                    "discharging_time_s": None},
        "keyboard": {"layout_id": _layout_id(L.get("keyboard"), kb), "map": kb} if kb else None,
    }
    if gpu:
        surfaces["gpu"] = gpu["surface"]
    surfaces = {k: v for k, v in surfaces.items() if v is not None}

    profile = {
        "schema_version": 4,
        "schema_revision": 1,
        "requires": [
            "display", "input", "fonts", "speech", "media.devices",
            *(["appearance.system_fonts"] if sysf else []),
            *(["keyboard.map"] if kb else []),
            *(gpu["requires"] if gpu else []),
        ],
        "provenance": {
            "source": "synthetic",
            "model": {"version": t["model"]["version"], "sha256": t["model"]["sha256"],
                      "created_at": t["model"]["created_at"]},
            "generator": {"name": "ant0-population-generator", "version": LINUX_GENERATOR_VERSION,
                          "algorithm": LINUX_GENERATE_ALGORITHM},
            "seed_id": hashlib.sha256(_SEED_ID_DOMAIN + seed).hexdigest()[:32],
        },
        "identity": {
            "os": {"family": "linux", "release": os_release, "platform_version": "",
                   "architecture": "arm64" if uach.get("architecture") == "arm" else "x86_64"},
            "engine": {"family": "blink", "major": t["engine"]["major"]},
            "brand": {"id": "chrome", "version": t["engine"]["chrome_version"]},
            "form_factor": ff,
            "device_model": "",
        },
        "surfaces": surfaces,
    }
    validate_persona_profile_v4(profile)
    return profile


def linux_model_info() -> Dict[str, str]:
    """Table identity of the Linux model (version and hash), for provenance checks."""
    m = _table()["model"]
    return {"version": m["version"], "sha256": m["sha256"]}


__all__ = [
    "LINUX_GENERATE_ALGORITHM", "LINUX_GENERATOR_VERSION", "LINUX_FONT_FAMILIES",
    "linux_gpu_surface", "generate_linux_persona", "linux_model_info",
]
