"""light_stealth is a deprecated alias of light_profile (parity with the Node SDK)."""

import pytest

from ant0browser._fingerprint import (
    FINGERPRINT_KEYS,
    _light_profile_values,
    _light_stealth_values,
    fingerprint_args,
    persona_dpr,
)


def test_both_names_are_fingerprint_keys():
    assert "light_profile" in FINGERPRINT_KEYS
    assert "light_stealth" in FINGERPRINT_KEYS


def test_alias_maps_to_the_new_name():
    legacy = {"light_stealth": True, "fingerprint": "seed-x"}
    current = {"light_profile": True, "fingerprint": "seed-x"}
    assert fingerprint_args(legacy) == fingerprint_args(current)
    hw = _light_profile_values("seed-x")["hardware_concurrency"]
    assert f"--fingerprint-hardware-concurrency={hw}" in fingerprint_args(legacy)
    assert persona_dpr(legacy) == persona_dpr(current) is not None
    assert _light_stealth_values is _light_profile_values


def test_equal_values_are_accepted():
    current = {"light_profile": True, "fingerprint": "seed-x"}
    assert fingerprint_args({**current, "light_stealth": True}) == fingerprint_args(current)


def test_conflicting_values_are_refused():
    with pytest.raises(ValueError, match="different values"):
        fingerprint_args({"light_profile": True, "light_stealth": False})
    with pytest.raises(ValueError, match="different values"):
        persona_dpr({"light_profile": False, "light_stealth": True})


def test_false_on_both_does_nothing():
    assert fingerprint_args({"light_profile": False, "light_stealth": False}) == fingerprint_args({})


def test_alias_issues_a_deprecation_warning():
    with pytest.warns(DeprecationWarning, match="light_stealth is deprecated; use light_profile"):
        fingerprint_args({"light_stealth": True, "fingerprint": "seed-x"})
