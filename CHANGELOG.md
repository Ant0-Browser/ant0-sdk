# Changelog

Ant0 Browser SDK releases (npm `ant0-browser`, PyPI `ant0-browser`). Node and Python ship the same version.

## Unreleased

## 0.2.3 (2026-12-03)

npm `0.2.3` (`latest`), PyPI `0.2.3`. Stable release with the changes from 0.2.3-beta.1 to beta.4 below: identities follow the host OS, the Translate fix for Playwright 1.65, installed browsers launch again on Linux after their first start, and the Node.js 22 / Python 3.10 floors.

## 0.2.3-beta.4 (2026-12-03)

npm `0.2.3-beta.4`, PyPI `0.2.3b4`.

- On Linux, launching an installed Ant0 browser no longer fails with `browser.unexpected_file` after the browser has been started once (the engine's empty `extensions` folder and the SDK's generated font configuration are accepted).

## 0.2.3-beta.3 (2026-12-03)

npm `0.2.3-beta.3`, PyPI `0.2.3b3`.

- `launch()` and `launch_persistent_context()` always disable Chrome's `Translate` feature themselves. Playwright 1.65 stopped disabling it by default, so with a newer Playwright the translate bubble came back in Ant0 launches.
- The Node SDK now requires Node.js 22 or newer (`engines.node` `>=22`; tested on 22, 24 and 26).
- The Python SDK now requires Python 3.10 or newer (`requires-python` `>=3.10`; tested on 3.10 to 3.14).

## 0.2.3-beta.2 (2026-12-02)

npm `0.2.3-beta.2`, PyPI `0.2.3b2`.

- Internal rename: the SDK's fingerprint option builder calls its seed-derived hardware bundle `lightProfile` (Python `light_profile`) instead of `lightStealth` (`light_stealth`). Neither name is a `launch()` option: top-level light options were removed earlier with the identity API (see docs/FINGERPRINT-MODES.md, "Removed APIs") and are still rejected with `sdk.identity_invalid`. Nothing changes for code that uses the public API. (An earlier version of this entry described `lightStealth` as a deprecated launch option alias; that was wrong.)
- Repeated clicks inside the same element land on slightly different points.
- On Linux, a work area that ends past the screen edge starts at the screen origin, at any width.
- Headful direct launches keep windows active when another window covers them.

## 0.2.3-beta.1 (2026-11-24)

npm `0.2.3-beta.1`, PyPI `0.2.3b1`.

- A generated identity now follows the host OS (a Linux persona on Linux). Use `identity.os` to choose a different one.
- Native identities present the Chrome brand.
- New warnings for cross-OS identities, hosts with a software GPU, and the unsupported HLSL dialect.
- Humanized input is upgraded: frame-paced mouse moves, timing that scales with target size, curved paths with overshoot, notch-based wheel scrolling, and a natural typing rhythm with key overlap. Timing is drawn fresh for each session.
- Linux personas get Linux font settings on engines that ship them.
- Speech voices follow the browser brand, in both SDKs. The 19 Google network voices are listed only under the Chrome brand; under Edge or no brand they are dropped (a Linux persona then lists no voices). Under Chrome a list that already holds some network voices becomes the local voices plus exactly the 19, and a list with none is left for the engine (ant0.14) to extend, so nothing is doubled. Android and macOS are untouched.

## 0.2.2 (2026-11-23)

- The SDK no longer downloads or uses a Windows font pack. `resolveFontPack` and `resolve_font_pack` are deprecated and return nothing. Windows profiles on Linux use the bundled look-alike fonts.

## 0.2.1 (2026-11-22)

### Behaviour change

**A platform override that contradicts the persona's OS now raises `sdk.identity_platform_mismatch`; before 0.2.1 it was accepted silently.** The error is raised before any browser starts, so a run can no longer present a mixed identity.

- Personas in the older format are Windows-only, so `platform: "linux"` on one is now an error. Drop the override, or use a persona of the OS you want.
- A matching platform, no override, or a persona that names no OS still passes.

### Fixes

- `launch()` keeps MediaRouter enabled. Playwright's default `--disable-features` list turned it off, which made every `launch()` page look automated. `serve()` and the launch plan never passed it. A `--disable-features` you pass yourself is still honoured.
- `serve()` fails with `PersonaFileRejectedError` when the engine reports that the profile remains inactive (an invalid persona). Previously it returned a running browser on host values with no persona. The engine is stopped before the error is raised.
- Playwright's `--enable-unsafe-swiftshader` default is dropped on Windows hosts, where it forced WebGL onto SwiftShader instead of the D3D11 path a real Windows Chrome uses. Linux hosts are unchanged on purpose, because headless Linux servers often need SwiftShader for WebGL.
- The local persona generator now follows the same Windows coherence rules as the cloud. It only draws graphics rows whose WebGL renderer carries ANGLE's 8-digit device id (ids are never made up), and it normalises display rows to a bottom taskbar of 48 px. The generator version is now 1.1.0, so locally generated personas differ from those of 0.2.0.

## 0.2.0 (2026-11-20)

- Native runtime consumer: with no explicit binary or `ANT0_BROWSER_BINARY`, the SDK finds the default engine installed by the Ant0 app.
