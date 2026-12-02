import { describe, it, expect } from "vitest";
import { withShaderDialect, SHADER_DIALECT_ENV } from "../src/shaderdialect.js";

describe("withShaderDialect", () => {
  it("is off by default and leaves the env untouched", () => {
    // An undefined env must stay undefined so Playwright uses its default child env, exactly as
    // before the option existed.
    expect(withShaderDialect(undefined, undefined)).toBeUndefined();
  });

  it("passes an existing env through unchanged when no dialect is asked for", () => {
    const base = { FONTCONFIG_FILE: "/tmp/fonts.conf" };
    expect(withShaderDialect(undefined, base)).toBe(base);
  });

  it("does not set the variable for hlsl (the engine has no implementation)", () => {
    const env = withShaderDialect("hlsl", {}, true)!;
    expect(env[SHADER_DIALECT_ENV]).toBeUndefined();
  });

  it("normalises the value", () => {
    const env = withShaderDialect("  HLSL  ", {}, true)!;
    expect(env[SHADER_DIALECT_ENV]).toBeUndefined();
  });

  it("rejects an unknown dialect", () => {
    // Rejected rather than ignored: a typo would otherwise look like it worked while the engine
    // kept reporting the honest dialect.
    expect(() => withShaderDialect("glsl", {})).toThrow(/shaderDialect/);
  });

  it("keeps what the font wiring already put in the env", () => {
    const env = withShaderDialect("hlsl", { FONTCONFIG_FILE: "/tmp/fonts.conf" }, true)!;
    expect(env.FONTCONFIG_FILE).toBe("/tmp/fonts.conf");
  });

  it("uses the variable name the engine reads", () => {
    // The engine reads this exact name from the GPU process environment; renaming either side
    // silently disables the feature.
    expect(SHADER_DIALECT_ENV).toBe("ANT0_BROWSER_SHADER_DIALECT");
  });
});
