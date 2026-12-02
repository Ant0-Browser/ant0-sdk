import pytest

from ant0browser._fingerprint import fingerprint_args
from ant0browser._warnings import (
    CROSS_OS_IDENTITY_CODE, apply_software_gpu_default, coherence_warnings, emit_coherence_warnings,
    host_gpu_is_software,
)
from ant0browser.identity import prepare_identity_options
from ant0browser import _fingerprint

KEYS = _fingerprint.FINGERPRINT_KEYS


def test_native_identity_defaults_to_chrome_brand():
    for options in ({}, {"identity": {"mode": "native"}}):
        _mode, prepared = prepare_identity_options(options, KEYS)
        assert prepared["brand"] == "chrome"
        assert "--fingerprint-brand=chrome" in fingerprint_args(
            {k: v for k, v in prepared.items() if k in KEYS}, identity_api=True)


def test_explicit_brand_wins_over_native_default():
    _mode, prepared = prepare_identity_options(
        {"identity": {"mode": "native"}, "overrides": {"brand": "Edge"}}, KEYS)
    assert prepared["brand"] == "Edge"
    args = fingerprint_args({"brand": prepared["brand"]}, identity_api=True)
    assert "--fingerprint-brand=Edge" in args and "--fingerprint-brand=chrome" not in args


V2 = lambda os_: {"schema_version": 2, "compatibility": {"os_family": os_}}
V4 = lambda os_: {"schema_version": 4, "identity": {"os": {"family": os_}}}


def _cross(opts, host):
    return [w for w in coherence_warnings(opts, host_platform=host, build_major="149")
            if w["code"] == CROSS_OS_IDENTITY_CODE]


@pytest.mark.parametrize("mk", [V2, V4])
def test_cross_os_warns_once_not_for_same_os(mk):
    w = _cross({"fingerprint_profile": mk("windows"), "headless": False}, "linux")
    assert len(w) == 1 and "text rendering" in w[0]["message"] and "tampering" in w[0]["message"]
    assert _cross({"fingerprint_profile": mk("windows"), "headless": False}, "win32") == []
    assert _cross({"fingerprint_profile": mk("linux"), "headless": False}, "linux") == []
    assert _cross({"headless": False}, "linux") == []  # native: no persona


def test_cross_os_prints_once_and_quiet_suppresses(capsys, monkeypatch):
    opts = {"fingerprint_profile": V2("windows"), "headless": False}
    emit_coherence_warnings(opts, host_platform="linux", build_major="149")
    assert capsys.readouterr().err.count("claims windows") == 1
    emit_coherence_warnings(opts, quiet=True, host_platform="linux", build_major="149")
    monkeypatch.setenv("ANT0_BROWSER_NO_WARN", "1")
    emit_coherence_warnings(opts, host_platform="linux", build_major="149")
    assert capsys.readouterr().err == ""


SW = lambda: ["Microsoft Basic Display Adapter"]


def test_host_gpu_is_software(tmp_path):
    assert host_gpu_is_software("linux", dri_dir=str(tmp_path)) is True
    (tmp_path / "renderD128").write_text("")
    assert host_gpu_is_software("linux", dri_dir=str(tmp_path)) is False
    assert host_gpu_is_software("win32", windows_adapters=SW) is True
    assert host_gpu_is_software("win32", windows_adapters=lambda: ["Intel(R) UHD Graphics", "Microsoft Basic Display Adapter"]) is False
    assert host_gpu_is_software("win32", windows_adapters=lambda: []) is False  # could not tell
    assert host_gpu_is_software("darwin") is False


def test_software_host_defaults_gpu_string_spoof_off(capsys):
    fp = {}
    assert apply_software_gpu_default(fp, "synthetic", host_platform="win32", windows_adapters=SW)
    assert fp["gpu_string_spoof"] is False
    err = capsys.readouterr().err
    assert "[gpu-software-host]" in err and "no hardware GPU" in err
    assert "--disable-gpu-string-spoof" in fingerprint_args(fp, identity_api=True)


def test_caller_value_hardware_host_and_native_are_unchanged(capsys):
    fp = {"gpu_string_spoof": True}
    assert not apply_software_gpu_default(fp, "captured", host_platform="win32", windows_adapters=SW)
    assert fp["gpu_string_spoof"] is True
    hw = {}
    assert not apply_software_gpu_default(hw, "captured", host_platform="win32", windows_adapters=lambda: ["NVIDIA GeForce RTX 3060"])
    native = {}
    assert not apply_software_gpu_default(native, "native", host_platform="win32", windows_adapters=SW)
    assert hw == {} and native == {} and capsys.readouterr().err == ""


def test_quiet_keeps_the_default_but_prints_nothing(capsys):
    fp = {}
    apply_software_gpu_default(fp, "synthetic", quiet=True, host_platform="win32", windows_adapters=SW)
    assert fp["gpu_string_spoof"] is False and capsys.readouterr().err == ""


def test_software_default_skipped_on_engines_older_than_ant0_8(capsys):
    for v in ("158.0.8127.18-ant0.7", None):
        fp = {}
        assert not apply_software_gpu_default(fp, "synthetic", host_platform="win32", windows_adapters=SW, engine_version=v)
        assert "gpu_string_spoof" not in fp
    assert capsys.readouterr().err == ""
    for v in ("158.0.8127.18-ant0.8", "158.0.8127.18-ant0.dev"):
        fp = {}
        assert apply_software_gpu_default(fp, "synthetic", quiet=True, host_platform="win32", windows_adapters=SW, engine_version=v)
        assert fp["gpu_string_spoof"] is False


def test_explicit_value_still_honoured_on_old_engine():
    fp = {"gpu_string_spoof": True}
    assert not apply_software_gpu_default(fp, "synthetic", quiet=True, host_platform="win32", windows_adapters=SW,
                                          engine_version="158.0.8127.18-ant0.7")
    assert fp["gpu_string_spoof"] is True
