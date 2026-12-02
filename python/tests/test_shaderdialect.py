import pytest

from ant0browser import _shaderdialect
from ant0browser._shaderdialect import ENV_VAR, apply_shader_dialect


def test_absent_by_default_leaves_env_untouched():
    # The whole point is that this is off unless asked for: an untouched pw_kwargs means Playwright
    # uses the default child env, exactly as before the option existed.
    kw = {}
    apply_shader_dialect(None, kw)
    assert kw == {}


def test_empty_string_is_also_off():
    kw = {}
    apply_shader_dialect("", kw)
    assert kw == {}


def test_hlsl_warns_and_does_not_set_the_variable(capsys):
    # ant0.14 has no implementation of the variable, so setting it would only pretend it worked.
    kw = {}
    apply_shader_dialect("hlsl", kw)
    assert kw == {}
    err = capsys.readouterr().err
    assert "[shader-dialect-no-effect]" in err and "no effect" in err


def test_quiet_and_no_warn_suppress_the_warning(capsys, monkeypatch):
    apply_shader_dialect("  HLSL  ", {}, quiet=True)
    monkeypatch.setenv("ANT0_BROWSER_NO_WARN", "1")
    apply_shader_dialect("hlsl", {})
    assert capsys.readouterr().err == ""


def test_unknown_dialect_is_rejected():
    # Rejected rather than silently ignored: a typo would otherwise look like it worked while the
    # engine kept reporting the honest dialect.
    with pytest.raises(ValueError):
        apply_shader_dialect("glsl", {})


def test_env_var_name_is_the_one_the_engine_reads():
    # The engine reads this exact name from the GPU process environment; renaming either side
    # silently disables the feature.
    assert _shaderdialect.ENV_VAR == "ANT0_BROWSER_SHADER_DIALECT"
