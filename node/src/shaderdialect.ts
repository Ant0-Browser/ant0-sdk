/**
 * Optional HLSL shader dialect for a Windows persona on a non-Windows host.
 *
 * `WEBGL_debug_shaders.getTranslatedShaderSource()` returns whatever ANGLE's active backend
 * produced. A Windows persona advertises a Direct3D11 renderer, but on a Linux host the Vulkan
 * backend answers with a SPIR-V dump, so the renderer string and the dialect beside it contradict
 * each other. `shaderDialect: "hlsl"` makes the engine re-translate the shader to HLSL for that
 * query alone — rendering is untouched, and the result is byte-identical to what the Windows build
 * reports.
 *
 * NO EFFECT ON ENGINE ant0.14: no engine release implements `ANT0_BROWSER_SHADER_DIALECT` yet, so the
 * SDK accepts `"hlsl"`, prints a warning that it does nothing, and does not set the variable. The
 * reported shader dialect stays the honest backend's. An unknown value still throws.
 */

import { SdkInputError } from "./errors.js";

/** Code of the warning printed when `shaderDialect: "hlsl"` is given (same in the Python SDK). */
export const SHADER_DIALECT_NO_EFFECT_CODE = "shader-dialect-no-effect";
export const SHADER_DIALECT_NO_EFFECT_MESSAGE =
  'shaderDialect "hlsl" has no effect on this engine (ant0.14 does not implement it), so the shader ' +
  "dialect the page reads stays the real backend's. The option is accepted and ignored.";

export const SHADER_DIALECT_ENV = "ANT0_BROWSER_SHADER_DIALECT";

/** The dialects the engine understands. Anything else is a typo, not a feature. */
export type ShaderDialect = "hlsl";

const VALID: readonly string[] = ["hlsl"];

/**
 * Validate `shaderDialect` for a launch env.
 *
 * Returns `baseEnv` untouched in every valid case — including `undefined`, so the default
 * Playwright env is preserved rather than being replaced by a copy of `process.env`. For "hlsl" the
 * variable is NOT set (the engine has no implementation); a warning is printed unless `quiet` or
 * ANT0_BROWSER_NO_WARN.
 *
 * Throws on an unknown dialect rather than ignoring it: a typo would otherwise look like it worked
 * while the engine kept reporting the honest dialect.
 */
export function withShaderDialect(
  dialect: string | undefined,
  baseEnv: Record<string, string | undefined> | undefined,
  quiet?: boolean,
): Record<string, string | undefined> | undefined {
  if (!dialect) return baseEnv;
  const value = String(dialect).trim().toLowerCase();
  if (!VALID.includes(value)) {
    throw new SdkInputError("sdk.shader_dialect_invalid", 
      `shaderDialect must be one of ${VALID.join(", ")} (got ${JSON.stringify(dialect)})`,
    );
  }
  if (!quiet && !process.env.ANT0_BROWSER_NO_WARN)
    process.stderr.write(`ant0-browser: warning: [${SHADER_DIALECT_NO_EFFECT_CODE}] ${SHADER_DIALECT_NO_EFFECT_MESSAGE}\n`);
  return baseEnv;
}
