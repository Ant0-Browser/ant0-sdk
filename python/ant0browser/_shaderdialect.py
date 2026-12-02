"""Optional HLSL shader dialect for a Windows persona on a non-Windows host.

``WEBGL_debug_shaders.getTranslatedShaderSource()`` returns whatever ANGLE's active backend
produced. A Windows persona advertises a Direct3D11 renderer, but on a Linux host the Vulkan
backend answers with a SPIR-V dump, so the renderer string and the dialect beside it contradict
each other. ``shader_dialect="hlsl"`` makes the engine re-translate the shader to HLSL for that
query alone -- rendering is untouched, and the result is byte-identical to what the Windows build
reports.

NO EFFECT ON ENGINE ant0.14: no engine release implements ``ANT0_BROWSER_SHADER_DIALECT`` yet, so the
SDK accepts ``"hlsl"``, prints a warning that it does nothing, and does not set the variable. The
reported shader dialect stays the honest backend's. An unknown value still raises.
"""

import os
import sys
from ._errors import SdkValueError

ENV_VAR = "ANT0_BROWSER_SHADER_DIALECT"
_VALID = ("hlsl",)
NO_EFFECT_CODE = "shader-dialect-no-effect"
NO_EFFECT_MESSAGE = (
    'shader_dialect "hlsl" has no effect on this engine (ant0.14 does not implement it), so the shader '
    "dialect the page reads stays the real backend's. The option is accepted and ignored.")


def apply_shader_dialect(value, pw_kwargs, quiet=False):
    """Validate ``shader_dialect``. ``"hlsl"`` is accepted but the engine has no implementation, so
    ``ANT0_BROWSER_SHADER_DIALECT`` is NOT set and ``pw_kwargs`` is left untouched; a warning is printed
    unless ``quiet`` or ANT0_BROWSER_NO_WARN. No-op when ``value`` is falsy. Raises on an unknown value.
    """
    if not value:
        return
    dialect = str(value).strip().lower()
    if dialect not in _VALID:
        raise SdkValueError("sdk.shader_dialect_invalid", 
            "shader_dialect must be one of %s (got %r)" % (", ".join(_VALID), value))
    if not quiet and not os.environ.get("ANT0_BROWSER_NO_WARN"):
        print("ant0browser: warning: [%s] %s" % (NO_EFFECT_CODE, NO_EFFECT_MESSAGE), file=sys.stderr, flush=True)
