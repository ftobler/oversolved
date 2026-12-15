"""Tests for the load average check gate."""

import os
import subprocess
from pathlib import Path


def test_load_check_no_threshold_allows():
    """When OVERSOLVED_MAX_LOAD is unset, load_check should always pass."""
    # Strip the variable from the environment to test the "unset" case
    env = os.environ.copy()
    env.pop("OVERSOLVED_MAX_LOAD", None)
    result = subprocess.run(
        ["bash", "-c", ". ./load-gate.sh && load_check"],
        cwd=Path(__file__).parent.parent,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, f"load_check should pass with no threshold: {result.stderr}"


def test_load_check_high_threshold_allows():
    """When threshold is very high, load_check should always pass immediately."""
    env = os.environ.copy()
    env["OVERSOLVED_MAX_LOAD"] = "999"
    result = subprocess.run(
        ["bash", "-c", ". ./load-gate.sh && load_check"],
        cwd=Path(__file__).parent.parent,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, f"load_check should pass with high threshold: {result.stderr}"
    # Should not wait (no "waiting" message)
    assert "waiting" not in result.stderr.lower(), f"should not wait with high threshold: {result.stderr}"


def test_load_check_timeout_refuses():
    """When threshold is very low and wait timeout is reached, load_check should refuse."""
    # Use threshold 0 (always true: load >= 0) and short timeout to force refusal
    env = os.environ.copy()
    env["OVERSOLVED_MAX_LOAD"] = "0"
    env["OVERSOLVED_MAX_LOAD_WAIT"] = "1"

    result = subprocess.run(
        ["bash", "-c", ". ./load-gate.sh && load_check"],
        cwd=Path(__file__).parent.parent,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )

    # Should refuse after timeout (threshold 0 means load >= 0 is always true)
    assert result.returncode == 1, f"load_check should refuse after timeout: {result.stderr}"
    assert "refusing" in result.stderr.lower(), f"should print refusal message: {result.stderr}"
    assert "waited" in result.stderr.lower(), f"should mention wait time: {result.stderr}"


def test_load_check_reads_proc_loadavg():
    """Verify that load_check function is defined and doesn't crash."""
    env = os.environ.copy()
    env.pop("OVERSOLVED_MAX_LOAD", None)
    result = subprocess.run(
        ["bash", "-c", ". ./load-gate.sh && declare -F load_check && load_check"],
        cwd=Path(__file__).parent.parent,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )
    # Should not error out, and function should be defined
    assert result.returncode == 0, f"load_check should not crash: {result.stderr}"
    assert "load_check" in result.stdout, f"function should be defined: {result.stdout}"


def test_load_check_malformed_threshold_allows_with_warning():
    """When threshold is malformed, load_check should warn and allow (not refuse)."""
    # Test various malformed values that should be rejected
    malformed_values = ["abc", ".", ".5", "5.", "1.2.3", "-1", " 5"]
    for value in malformed_values:
        env = os.environ.copy()
        env["OVERSOLVED_MAX_LOAD"] = value
        result = subprocess.run(
            ["bash", "-c", ". ./load-gate.sh && load_check"],
            cwd=Path(__file__).parent.parent,
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
        )
        assert result.returncode == 0, f"load_check should allow with malformed threshold '{value}': {result.stderr}"
        assert "warning" in result.stderr.lower(), f"should warn about malformed threshold '{value}': {result.stderr}"


def test_load_check_valid_fractional_threshold_accepted():
    """Valid fractional thresholds like 1.5, 0.5 should be accepted without warning."""
    # Test various valid fractional values
    valid_values = ["1.5", "0.5", "12.75", "0.1", "100.0"]
    for value in valid_values:
        env = os.environ.copy()
        env["OVERSOLVED_MAX_LOAD"] = value
        # Use a short timeout to avoid waiting if load is above threshold
        # We're testing that the threshold validation accepts fractional values,
        # not testing the wait behavior (which is covered by other tests)
        env["OVERSOLVED_MAX_LOAD_WAIT"] = "1"
        result = subprocess.run(
            ["bash", "-c", ". ./load-gate.sh && load_check"],
            cwd=Path(__file__).parent.parent,
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
        )
        # Should not warn (threshold is valid), regardless of whether it passes or refuses
        assert "warning" not in result.stderr.lower(), f"should not warn about valid threshold '{value}': {result.stderr}"


def test_load_check_threshold_validation_matrix():
    """Threshold validation accepts valid numbers and rejects malformed ones."""
    # Valid thresholds (should not warn)
    valid = ["5", "12", "1.5", "0.5", "12.75", "0.1", "100.0"]
    for value in valid:
        env = os.environ.copy()
        env["OVERSOLVED_MAX_LOAD"] = value
        env["OVERSOLVED_MAX_LOAD_WAIT"] = "1"  # Short timeout to avoid waiting
        result = subprocess.run(
            ["bash", "-c", ". ./load-gate.sh && load_check"],
            cwd=Path(__file__).parent.parent,
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
        )
        assert "warning" not in result.stderr.lower(), f"should not warn about valid threshold '{value}': {result.stderr}"

    # Invalid thresholds (should warn and allow)
    invalid = [".", ".5", "5.", "1.2.3", "abc", "-1", " 5", "1..2"]
    for value in invalid:
        env = os.environ.copy()
        env["OVERSOLVED_MAX_LOAD"] = value
        result = subprocess.run(
            ["bash", "-c", ". ./load-gate.sh && load_check"],
            cwd=Path(__file__).parent.parent,
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
        )
        assert result.returncode == 0, f"should allow with invalid threshold '{value}': {result.stderr}"
        assert "warning" in result.stderr.lower(), f"should warn about invalid threshold '{value}': {result.stderr}"


def test_load_check_malformed_wait_falls_back_to_default():
    """When OVERSOLVED_MAX_LOAD_WAIT is malformed, should warn and use default."""
    env = os.environ.copy()
    env["OVERSOLVED_MAX_LOAD"] = "999"  # High threshold so it passes immediately
    env["OVERSOLVED_MAX_LOAD_WAIT"] = "abc"  # Malformed wait time
    result = subprocess.run(
        ["bash", "-c", ". ./load-gate.sh && load_check"],
        cwd=Path(__file__).parent.parent,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )
    # Should warn about malformed wait but still pass (high threshold)
    assert result.returncode == 0, f"load_check should pass with high threshold: {result.stderr}"
    assert "warning" in result.stderr.lower(), f"should warn about malformed wait: {result.stderr}"
