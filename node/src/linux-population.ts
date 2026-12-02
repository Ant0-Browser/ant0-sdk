/** Offline Linux persona generation (ant0/persona-generate-linux/v1), schema 4.
 *
 * Deterministic and identical to the Python mirror. Data comes only from the generated table
 * (./linux-population-table.ts), the measured LINUX_VOICES and the fixed shape constants below. The
 * Windows generator (./population-model.ts) is not involved. Host-supplied surfaces (gpu.webgl,
 * gpu.webgpu, media.webrtc, media.decoding, appearance.system_colors) are never emitted. */

import { createHash } from "node:crypto";
import { Drbg, PopulationModelError, frame, keyBytes } from "./population-model.js";
import { LINUX_TABLE_JSON } from "./linux-population-table.js";
import { LINUX_VOICES } from "./speech-coherence.js";
import { assertPersonaProfileV4, type PersonaProfileV4 } from "./persona-profile-v4.js";

export const LINUX_GENERATE_ALGORITHM = "ant0/persona-generate-linux/v1";
export const LINUX_GENERATOR_VERSION = "1.2.0";
const DOMAIN = Buffer.from("ant0/persona-generate-linux/v1\0", "ascii");
const SEED_ID_DOMAIN = Buffer.from("ant0/persona-seed-id/v1", "utf8");

/** Linux core families of the population model that render through the bundled font pack (sorted by code point). */
export const LINUX_FONT_FAMILIES: readonly string[] = [
  "Arial", "Arimo", "Courier New", "Cousine", "DejaVu Sans", "Times New Roman", "Tinos",
];

type Cell = Array<[number, number]>;
interface Level { key: string[]; cells: Record<string, Cell> }
interface TableNode { levels: Level[]; values: any[]; layout_ids?: string[] }
interface LinuxTable {
  model: { version: string; sha256: string; created_at: string };
  k_floor: number;
  engine: { major: number; chrome_version: string };
  linux: Record<string, TableNode>;
  borrowed_windows: Record<string, TableNode>;
}

/** The GPU seam. Linux GPU strings are host-supplied until a generated Linux GPU exists; when this
 * returns a surface, the generator adds `surfaces.gpu` and the matching `requires` entries. */
export function linuxGpuSurface(): { surface: Record<string, unknown>; requires: string[] } | null {
  return null;
}

let cachedTable: LinuxTable | undefined;
function table(): LinuxTable {
  return (cachedTable ??= JSON.parse(LINUX_TABLE_JSON) as LinuxTable);
}

function pick(cell: Cell, drbg: Drbg): number {
  let total = 0n;
  for (const [, weight] of cell) total += BigInt(weight);
  const target = drbg.drawU64() % total;
  let cumulative = 0n;
  for (const [idx, weight] of cell) {
    cumulative += BigInt(weight);
    if (target < cumulative) return idx;
  }
  return cell[cell.length - 1]![0];
}

type Ctx = Record<string, unknown>;
function node(nodes: Record<string, TableNode>, name: string, ctx: Ctx, drbg: Drbg): any {
  const n = nodes[name];
  if (!n) return null;
  for (const level of n.levels) {
    const vals = level.key.map((k) => ctx[k]);
    if (vals.some((v) => v === null || v === undefined)) continue;
    const cell = level.cells[vals.map((v) => String(v)).join("|")];
    if (cell && cell.length > 0) return n.values[pick(cell, drbg)];
  }
  return null;
}

/** Canonical JSON: keys sorted, no whitespace. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function layoutId(n: TableNode | undefined, kb: Record<string, string>): string {
  const want = canonical(kb);
  if (n?.layout_ids) {
    for (let i = 0; i < n.values.length; i += 1) {
      if (canonical(n.values[i]) === want && n.layout_ids[i]) return n.layout_ids[i]!;
    }
  }
  if (kb.KeyQ === "q" && kb.KeyY === "y" && kb.KeyZ === "z" && kb.KeyA === "a") return "linux-us";
  return `linux-other-${createHash("sha256").update(want, "utf8").digest("hex").slice(0, 6)}`;
}

/**
 * The work area's left edge. The model's work_rest rows include a captured secondary-screen offset
 * (avail_left 1920 with no dock, dw 0), and its platform-level cell, the one any display without its
 * own cell falls back to, draws it about 18 percent of the time (the cloud sampler reads the row the
 * same way). A work area that ends past the screen's own right edge (avail_left + avail_width > width,
 * i.e. avail_left > dw since avail_width = width - dw) is not a work area of that screen, so it is
 * clamped to the screen's origin, on any screen width (a 2560x1080 screen too); a left dock
 * (avail_left == dw) is kept. The cloud applies the same rule to the personas it issues.
 * @internal exported for tests.
 */
export function availLeft(rest: { avail_left: number; dw: number }): number {
  return rest.avail_left > rest.dw ? 0 : rest.avail_left;
}

/** Deterministically generate and validate one schema 4 Linux persona. */
export function generateLinuxPersona(identityKey: string, deviceKey: string): PersonaProfileV4 {
  const t = table();
  const seed = createHash("sha256")
    .update(DOMAIN)
    .update(frame(keyBytes(identityKey, "identityKey")))
    .update(frame(keyBytes(deviceKey, "deviceKey")))
    .update(frame(Buffer.from(t.model.version, "utf8")))
    .digest();
  const drbg = new Drbg(seed);
  const L = t.linux;
  const W = t.borrowed_windows;
  const ctx: Ctx = { P: "linux", brand: "chrome" };

  const osRelease = node(L, "os_release", ctx, drbg);
  ctx.os_release = osRelease;
  node(L, "platform_version", ctx, drbg); // drawn, unused: Linux platform_version is ""
  const ff = node(L, "form_factor", ctx, drbg);
  ctx.ff = ff;
  const hc = node(L, "hardware_concurrency", ctx, drbg);
  ctx.hc = hc;
  const dm = node(W, "device_memory", { P: "windows", hc, ff, brand: "chrome" }, drbg);
  const disp = node(L, "display", ctx, drbg);
  if (!disp) throw new PopulationModelError("linux table produced no display");
  ctx.display = `${disp.width}x${disp.height}@${disp.device_pixel_ratio}`;
  const top = node(L, "work_top", ctx, drbg) ?? 0;
  const rest = node(L, "work_rest", ctx, drbg) ?? { dw: 0, dh_extra: 0, avail_left: 0 };
  const gamut = node(L, "color_gamut", ctx, drbg);
  ctx.gamut = gamut;
  const dr = node(L, "dynamic_range", ctx, drbg) ?? "standard";
  const inp = node(L, "input", ctx, drbg);
  const audio = node(L, "audio", ctx, drbg);
  const scheme = node(L, "color_scheme", ctx, drbg);
  const uach = node(L, "ua_ch", ctx, drbg);
  const heap = node(W, "js_heap_size_limit", { P: "windows", hc, ff, brand: "chrome" }, drbg);
  const sysf = node(L, "system_fonts", ctx, drbg);
  const kb = node(L, "keyboard", ctx, drbg);
  const bt = node(L, "bluetooth_available", ctx, drbg);
  const dnt = node(L, "do_not_track", ctx, drbg);
  const pdf = node(L, "pdf_viewer_enabled", ctx, drbg);
  const kinds: string[] = node(L, "media_device_kinds", ctx, drbg) ?? [];

  const gpu = linuxGpuSurface();
  const surfaces: Record<string, unknown> = {
    navigator: {
      platform: "Linux x86_64", vendor: "Google Inc.", product_sub: "20030107",
      hardware_concurrency: hc, device_memory_gb: dm, js_heap_size_limit: heap,
      pdf_viewer_enabled: pdf !== null ? Boolean(pdf) : true,
      do_not_track: dnt === "1" ? "1" : null,
      bluetooth_available: bt,
      ua_ch: {
        architecture: uach?.architecture ?? "x86", bitness: uach?.bitness ?? "64",
        wow64: uach?.wow64 ?? false, form_factors: ["Desktop"],
      },
    },
    display: {
      width: disp.width, height: disp.height,
      avail_width: disp.width - rest.dw, avail_height: disp.height - (top + rest.dh_extra),
      avail_left: availLeft(rest), avail_top: top,
      color_depth: disp.color_depth, pixel_depth: disp.color_depth,
      device_pixel_ratio: disp.device_pixel_ratio, color_gamut: gamut, dynamic_range: dr,
      orientation: { type: disp.width >= disp.height ? "landscape-primary" : "portrait-primary", angle: 0 },
    },
    input: inp ? { ...inp, touch_events: inp.max_touch_points > 0 } : null,
    appearance: { color_scheme: scheme, ...(sysf ? { system_fonts: sysf } : {}) },
    fonts: { families: [...LINUX_FONT_FAMILIES] },
    speech: {
      voices: LINUX_VOICES.map(([name, language, isDefault]) => ({
        voice_uri: name, name, language, local_service: false, default: isDefault,
      })),
    },
    audio,
    media: {
      can_play_type: { "application/vnd.apple.mpegurl": "" },
      devices: kinds.map((k) => ({ kind: k, label: "", device_id: "", group_id: "" })),
    },
    battery: { present: ff === "laptop", charging: true, level: 1, charging_time_s: 0, discharging_time_s: null },
    keyboard: kb ? { layout_id: layoutId(L.keyboard, kb), map: kb } : undefined,
    ...(gpu ? { gpu: gpu.surface } : {}),
  };
  for (const key of Object.keys(surfaces)) if (surfaces[key] === null || surfaces[key] === undefined) delete surfaces[key];

  const profile = {
    schema_version: 4,
    schema_revision: 1,
    requires: [
      "display", "input", "fonts", "speech", "media.devices",
      ...(sysf ? ["appearance.system_fonts"] : []),
      ...(kb ? ["keyboard.map"] : []),
      ...(gpu ? gpu.requires : []),
    ],
    provenance: {
      source: "synthetic",
      model: { version: t.model.version, sha256: t.model.sha256, created_at: t.model.created_at },
      generator: { name: "ant0-population-generator", version: LINUX_GENERATOR_VERSION, algorithm: LINUX_GENERATE_ALGORITHM },
      seed_id: createHash("sha256").update(SEED_ID_DOMAIN).update(seed).digest("hex").slice(0, 32),
    },
    identity: {
      os: {
        family: "linux", release: osRelease, platform_version: "",
        architecture: uach?.architecture === "arm" ? "arm64" : "x86_64",
      },
      engine: { family: "blink", major: t.engine.major },
      brand: { id: "chrome", version: t.engine.chrome_version },
      form_factor: ff,
      device_model: "",
    },
    surfaces,
  };
  assertPersonaProfileV4(profile);
  return profile as PersonaProfileV4;
}

/** Table identity of the Linux model (version and hash), for provenance checks. */
export function linuxModelInfo(): { version: string; sha256: string } {
  return { version: table().model.version, sha256: table().model.sha256 };
}
