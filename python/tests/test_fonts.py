import os

from ant0browser import _fonts


def _make_bundle(tmp_path):
    fonts = tmp_path / "fonts"
    fonts.mkdir()
    (fonts / "fonts.conf.template").write_text(
        "<fontconfig><dir>@FONTS_DIR@</dir><cachedir>@CACHE_DIR@</cachedir></fontconfig>"
    )
    return str(tmp_path / "chrome"), str(fonts)


def test_linux_font_env_non_linux(monkeypatch, tmp_path):
    # Fonts are a Linux-only concern; other platforms get nothing.
    monkeypatch.setattr(_fonts.sys, "platform", "win32")
    exe, _ = _make_bundle(tmp_path)
    assert _fonts.linux_font_env(exe) == {}


def test_linux_font_env_generates_conf(monkeypatch, tmp_path):
    monkeypatch.setattr(_fonts.sys, "platform", "linux")
    exe, fonts = _make_bundle(tmp_path)
    env = _fonts.linux_font_env(exe)
    conf_path = env["FONTCONFIG_FILE"]
    assert conf_path == os.path.join(fonts, "fonts.generated.conf")
    conf = open(conf_path, encoding="utf-8").read()
    assert "@FONTS_DIR@" not in conf and "@CACHE_DIR@" not in conf
    assert fonts in conf  # real fonts dir wired in


def test_linux_font_env_no_bundle(monkeypatch, tmp_path):
    monkeypatch.setattr(_fonts.sys, "platform", "linux")
    assert _fonts.linux_font_env(str(tmp_path / "chrome")) == {}


def test_apply_font_env_merges(monkeypatch, tmp_path):
    monkeypatch.setattr(_fonts.sys, "platform", "linux")
    exe, _ = _make_bundle(tmp_path)
    pw = {"env": {"MYVAR": "1"}}
    _fonts.apply_font_env(exe, pw)
    assert pw["env"]["MYVAR"] == "1"  # caller-supplied kept
    assert "FONTCONFIG_FILE" in pw["env"]
    assert len(pw["env"]) > 2  # os.environ merged in


def test_apply_font_env_noop_when_nothing_to_add(monkeypatch, tmp_path):
    monkeypatch.setattr(_fonts.sys, "platform", "win32")
    pw = {}
    _fonts.apply_font_env(str(tmp_path / "chrome"), pw)
    assert "env" not in pw  # untouched -> Playwright uses its default env


def test_linux_font_env_pack_mode_wires_real_fonts_no_clone_substitution(monkeypatch, tmp_path):
    # With a real font pack, wire it (+ clones as fallback) but DROP the Windows->clone
    # substitution so real Arial renders as real Arial, not Arimo.
    monkeypatch.setattr(_fonts.sys, "platform", "linux")
    exe, clones = _make_bundle(tmp_path)
    pack = tmp_path / "pack"; pack.mkdir(); (pack / "arial.ttf").write_bytes(b"x")
    env = _fonts.linux_font_env(exe, pack_dir=str(pack))
    conf = open(env["FONTCONFIG_FILE"], encoding="utf-8").read()
    assert str(pack) in conf            # real pack wired first
    assert clones in conf               # clones kept as fallback
    assert "Arimo" not in conf          # no forced clone substitution in pack mode
    assert "Segoe UI" in conf           # generics prefer the real families


def test_apply_font_env_threads_pack_dir(monkeypatch, tmp_path):
    monkeypatch.setattr(_fonts.sys, "platform", "linux")
    exe, _ = _make_bundle(tmp_path)
    pack = tmp_path / "pack"; pack.mkdir(); (pack / "arial.ttf").write_bytes(b"x")
    pw = {}
    _fonts.apply_font_env(exe, pw, pack_dir=str(pack))
    conf = open(pw["env"]["FONTCONFIG_FILE"], encoding="utf-8").read()
    assert str(pack) in conf


def _add_linux_template(fonts):
    open(os.path.join(fonts, "fonts.conf.linux.template"), "w", encoding="utf-8").write(
        "<fontconfig><!--linux--><dir>@FONTS_DIR@</dir><cachedir>@CACHE_DIR@</cachedir></fontconfig>"
    )


def test_linux_persona_renders_linux_template_to_own_file(monkeypatch, tmp_path):
    monkeypatch.setattr(_fonts.sys, "platform", "linux")
    exe, fonts = _make_bundle(tmp_path)
    _add_linux_template(fonts)
    env = _fonts.linux_font_env(exe, persona_os="linux")
    assert env["FONTCONFIG_FILE"] == os.path.join(fonts, "fonts.generated.linux.conf")
    conf = open(env["FONTCONFIG_FILE"], encoding="utf-8").read()
    assert "<!--linux-->" in conf and "@FONTS_DIR@" not in conf and fonts in conf


def test_windows_or_no_persona_keeps_default_template(monkeypatch, tmp_path):
    monkeypatch.setattr(_fonts.sys, "platform", "linux")
    exe, fonts = _make_bundle(tmp_path)
    _add_linux_template(fonts)
    for persona in (None, "windows"):
        env = _fonts.linux_font_env(exe, persona_os=persona)
        assert env["FONTCONFIG_FILE"] == os.path.join(fonts, "fonts.generated.conf")
        assert "<!--linux-->" not in open(env["FONTCONFIG_FILE"], encoding="utf-8").read()


def test_linux_persona_falls_back_when_linux_template_missing(monkeypatch, tmp_path):
    monkeypatch.setattr(_fonts.sys, "platform", "linux")
    exe, fonts = _make_bundle(tmp_path)
    env = _fonts.linux_font_env(exe, persona_os="linux")
    assert env["FONTCONFIG_FILE"] == os.path.join(fonts, "fonts.generated.conf")


def test_apply_font_env_threads_persona_os(monkeypatch, tmp_path):
    monkeypatch.setattr(_fonts.sys, "platform", "linux")
    exe, fonts = _make_bundle(tmp_path)
    _add_linux_template(fonts)
    pw = {}
    _fonts.apply_font_env(exe, pw, persona_os="linux")
    assert pw["env"]["FONTCONFIG_FILE"].endswith("fonts.generated.linux.conf")
