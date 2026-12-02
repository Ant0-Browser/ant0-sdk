import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { prepareIdentityOptions } from "../src/identity.js";
import { fingerprintArgs } from "../src/fingerprint.js";
import {
  coherenceWarnings, emitCoherenceWarnings, applySoftwareGpuDefault, hostGpuIsSoftware, CROSS_OS_IDENTITY_CODE,
} from "../src/warnings.js";
import { withShaderDialect, SHADER_DIALECT_ENV } from "../src/shaderdialect.js";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

let err: ReturnType<typeof vi.spyOn>;
const printed = () => err.mock.calls.map((c) => String(c[0])).join("");
beforeEach(() => { err = vi.spyOn(process.stderr, "write").mockImplementation(() => true); });
afterEach(() => { err.mockRestore(); delete process.env.ANT0_BROWSER_NO_WARN; });

describe("native identity brand", () => {
  it("defaults to chrome for an omitted or native identity", () => {
    for (const options of [{}, { identity: { mode: "native" } }]) {
      const prepared = prepareIdentityOptions(options);
      expect(prepared.options.brand).toBe("chrome");
      expect(fingerprintArgs(prepared.options as never, true)).toContain("--fingerprint-brand=chrome");
    }
  });
  it("an explicit brand wins", () => {
    const prepared = prepareIdentityOptions({ identity: { mode: "native" }, overrides: { brand: "Edge" } });
    expect(prepared.options.brand).toBe("Edge");
    const args = fingerprintArgs(prepared.options as never, true);
    expect(args).toContain("--fingerprint-brand=Edge");
    expect(args).not.toContain("--fingerprint-brand=chrome");
  });
});

describe("cross-os identity warning", () => {
  const v2 = (os: string) => ({ schema_version: 2, compatibility: { os_family: os } });
  const v4 = (os: string) => ({ schema_version: 4, identity: { os: { family: os } } });
  const count = (o: Record<string, unknown>, host: string) =>
    coherenceWarnings(o, host, "149").filter((w) => w.code === CROSS_OS_IDENTITY_CODE);

  it("warns once for a persona of another OS (v2 and v4), not for the same OS", () => {
    for (const mk of [v2, v4]) {
      const w = count({ fingerprintProfile: mk("windows"), headless: false }, "linux");
      expect(w).toHaveLength(1);
      expect(w[0].message).toMatch(/text rendering/);
      expect(w[0].message).toMatch(/tampering/);
      expect(count({ fingerprintProfile: mk("windows"), headless: false }, "win32")).toHaveLength(0);
      expect(count({ fingerprintProfile: mk("linux"), headless: false }, "linux")).toHaveLength(0);
    }
    expect(count({ fingerprintProfile: v2("macos"), headless: false }, "darwin")).toHaveLength(0);
    expect(count({ headless: false }, "linux")).toHaveLength(0); // native: no persona
  });
  it("prints once per launch, and quiet or ANT0_BROWSER_NO_WARN suppresses it", () => {
    const o = { fingerprintProfile: v2("windows"), headless: false };
    emitCoherenceWarnings(o, false, "linux", "149");
    expect(printed().match(/claims windows/g)).toHaveLength(1);
    err.mockClear();
    emitCoherenceWarnings(o, true, "linux", "149");
    process.env.ANT0_BROWSER_NO_WARN = "1";
    emitCoherenceWarnings(o, false, "linux", "149");
    expect(printed()).toBe("");
  });
});

describe("software-GPU host", () => {
  const swHost = { windowsAdapters: () => ["Microsoft Basic Display Adapter"] };
  it("detects Linux by the missing DRM device and Windows by Microsoft Basic adapters only", async () => {
    const empty = mkdtempSync(join(tmpdir(), "dri-"));
    expect(await hostGpuIsSoftware("linux", { driDir: empty })).toBe(true);
    writeFileSync(join(empty, "renderD128"), "");
    expect(await hostGpuIsSoftware("linux", { driDir: empty })).toBe(false);
    expect(await hostGpuIsSoftware("win32", swHost)).toBe(true);
    expect(await hostGpuIsSoftware("win32", { windowsAdapters: () => ["Intel(R) UHD Graphics", "Microsoft Basic Display Adapter"] })).toBe(false);
    expect(await hostGpuIsSoftware("win32", { windowsAdapters: () => [] })).toBe(false); // could not tell
    expect(await hostGpuIsSoftware("darwin")).toBe(false);
  });
  it("defaults gpuStringSpoof to false with a warning on a software host", async () => {
    const fp: Record<string, unknown> = {};
    expect(await applySoftwareGpuDefault(fp, "synthetic", false, "win32", swHost)).toBe(true);
    expect(fp.gpuStringSpoof).toBe(false);
    expect(printed()).toMatch(/\[gpu-software-host\].*no hardware GPU/);
    expect(fingerprintArgs(fp as never, true)).toContain("--disable-gpu-string-spoof");
  });
  it("a caller's value wins, a hardware host and a native identity are unchanged", async () => {
    const set: Record<string, unknown> = { gpuStringSpoof: true };
    expect(await applySoftwareGpuDefault(set, "captured", false, "win32", swHost)).toBe(false);
    expect(set.gpuStringSpoof).toBe(true);
    const hw: Record<string, unknown> = {};
    expect(await applySoftwareGpuDefault(hw, "captured", false, "win32", { windowsAdapters: () => ["NVIDIA GeForce RTX 3060"] })).toBe(false);
    expect("gpuStringSpoof" in hw).toBe(false);
    const native: Record<string, unknown> = {};
    expect(await applySoftwareGpuDefault(native, "native", false, "win32", swHost)).toBe(false);
    expect("gpuStringSpoof" in native).toBe(false);
    expect(printed()).toBe("");
  });
  it("quiet keeps the default but prints nothing", async () => {
    const fp: Record<string, unknown> = {};
    await applySoftwareGpuDefault(fp, "synthetic", true, "win32", swHost);
    expect(fp.gpuStringSpoof).toBe(false);
    expect(printed()).toBe("");
  });
});

describe("shaderDialect hlsl", () => {
  it("warns that it has no effect and does not set the variable", () => {
    const base = { A: "1" };
    const env = withShaderDialect("hlsl", base);
    expect(env).toBe(base);
    expect(env && SHADER_DIALECT_ENV in env).toBe(false);
    expect(printed()).toMatch(/\[shader-dialect-no-effect\].*no effect/);
    expect(withShaderDialect("hlsl", undefined)).toBeUndefined();
  });
  it("quiet suppresses the warning; an unknown value still throws", () => {
    err.mockClear();
    withShaderDialect("hlsl", {}, true);
    expect(printed()).toBe("");
    expect(() => withShaderDialect("glsl", {})).toThrow(/shaderDialect/);
  });
});
