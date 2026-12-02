import { describe, it, expect, vi } from "vitest";
import { fingerprintArgs, personaDpr, FINGERPRINT_KEYS, lightProfileValues, type FingerprintOptions } from "../src/fingerprint.js";

// A caller still on the deprecated name; this must keep compiling (it is only marked @deprecated).
const legacy: FingerprintOptions = { lightStealth: true, fingerprint: "seed-x" };
const current: FingerprintOptions = { lightProfile: true, fingerprint: "seed-x" };

describe("lightStealth is a deprecated alias of lightProfile", () => {
  it("both names are fingerprint keys", () => {
    expect(FINGERPRINT_KEYS).toContain("lightProfile");
    expect(FINGERPRINT_KEYS).toContain("lightStealth");
  });
  it("the alias produces exactly the same arguments and scale as the new name", () => {
    expect(fingerprintArgs(legacy)).toEqual(fingerprintArgs(current));
    expect(fingerprintArgs(legacy)).toContain(`--fingerprint-hardware-concurrency=${lightProfileValues("seed-x").hardwareConcurrency}`);
    expect(personaDpr(legacy)).toBe(personaDpr(current));
    expect(personaDpr(current)).toBeDefined();
  });
  it("equal values on both names are accepted", () => {
    expect(fingerprintArgs({ ...current, lightStealth: true })).toEqual(fingerprintArgs(current));
  });
  it("conflicting values are refused", () => {
    expect(() => fingerprintArgs({ lightProfile: true, lightStealth: false })).toThrow(/sdk\.light_profile_conflict|different values/);
    expect(() => personaDpr({ lightProfile: false, lightStealth: true })).toThrow(/different values/);
  });
  it("false on both names does nothing", () => {
    expect(fingerprintArgs({ lightProfile: false, lightStealth: false })).toEqual(fingerprintArgs({}));
  });
  it("the alias emits one DeprecationWarning per process", async () => {
    vi.resetModules();
    const spy = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    try {
      const fresh = await import("../src/fingerprint.js");
      fresh.fingerprintArgs({ lightProfile: true, fingerprint: "seed-x" });
      expect(spy).not.toHaveBeenCalled();
      fresh.fingerprintArgs(legacy);
      fresh.fingerprintArgs(legacy);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(expect.stringMatching(/lightStealth is deprecated; use lightProfile/),
        expect.objectContaining({ type: "DeprecationWarning", code: "ANT0_DEP_LIGHT_STEALTH" }));
    } finally {
      spy.mockRestore();
    }
  });
});
