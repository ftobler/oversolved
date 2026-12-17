"""Tests for the load average check gate."""

import os
import shlex
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).parent.parent

# The load read runs in a command substitution, so its call counter has to
# live outside the shell's own variables to persist between polls.
LOAD_DROPS_AFTER_TWO_POLLS = """
load_gate_avg() {
  read -r count < "$LOAD_GATE_COUNTER"
  count=$((count + 1))
  echo "$count" > "$LOAD_GATE_COUNTER"
  if [ "$count" -le 2 ]; then
    echo 5.00
  else
    echo 0.10
  fi
}
"""


def run_gate(
    *,
    load: str | None,
    threshold: str | None = None,
    wait: str | None = None,
    prelude: str = "",
    fake_sleep: bool = True,
) -> subprocess.CompletedProcess[str]:
    """Run load_check with a clean environment and the load and sleep seams faked.

    The caller's OVERSOLVED_MAX_LOAD settings are dropped so a developer's
    .env cannot decide what these cases observe. A fixed load and the sleep
    stub are injected after sourcing load-gate.sh; the timeout turns a
    regression that really sleeps into a fast failure.
    """
    env = os.environ.copy()
    env.pop("OVERSOLVED_MAX_LOAD", None)
    env.pop("OVERSOLVED_MAX_LOAD_WAIT", None)
    if threshold is not None:
        env["OVERSOLVED_MAX_LOAD"] = threshold
    if wait is not None:
        env["OVERSOLVED_MAX_LOAD_WAIT"] = wait

    lines = [". ./load-gate.sh"]
    if load is not None:
        lines.append(f"load_gate_avg() {{ echo {shlex.quote(load)}; }}")
    if fake_sleep:
        lines.append('load_gate_sleep() { echo "slept $1" >&2; }')
    if prelude:
        lines.append(prelude)
    lines.append("load_check")

    return subprocess.run(
        ["bash", "-c", "\n".join(lines)],
        cwd=REPO_ROOT,
        env=env,
        capture_output=True,
        text=True,
        timeout=10,
    )


def sleep_count(result: subprocess.CompletedProcess[str]) -> int:
    """How many times the fake sleep seam logged a 10 second poll wait."""
    return result.stderr.splitlines().count("slept 10")


def test_load_check_no_threshold_allows() -> None:
    """When OVERSOLVED_MAX_LOAD is unset, load_check should always pass."""
    result = run_gate(load="50")
    assert result.returncode == 0, result.stderr
    assert result.stderr == "", result.stderr


def test_load_check_below_threshold_allows_immediately() -> None:
    """A load below the threshold passes without sleeping or announcing a wait."""
    result = run_gate(load="0.40", threshold="12")
    assert result.returncode == 0, result.stderr
    assert sleep_count(result) == 0, result.stderr
    assert "waiting" not in result.stderr.lower(), result.stderr


def test_load_check_equal_to_threshold_is_over() -> None:
    """The gate compares with >=, so a load equal to the threshold waits."""
    result = run_gate(load="12.00", threshold="12", wait="10")
    assert result.returncode == 1, result.stderr
    assert sleep_count(result) == 1, result.stderr
    assert "waited 10s" in result.stderr, result.stderr


def test_load_check_timeout_refuses() -> None:
    """When the timeout is reached, load_check refuses after the poll waits."""
    result = run_gate(load="5.00", threshold="1", wait="20")
    assert result.returncode == 1, result.stderr
    assert sleep_count(result) == 2, result.stderr
    assert "refusing" in result.stderr.lower(), result.stderr
    assert "waited 20s" in result.stderr, result.stderr


def test_load_check_unreadable_load_allows() -> None:
    """An empty load reading never blocks a gate and never sleeps."""
    result = run_gate(load="", threshold="1")
    assert result.returncode == 0, result.stderr
    assert sleep_count(result) == 0, result.stderr


@pytest.mark.parametrize("threshold", ["5", "12", "1.5", "0.5", "12.75", "0.1", "100.0"])
def test_load_check_valid_threshold_accepted(threshold: str) -> None:
    """Valid numeric thresholds are accepted and pass under a low fixed load."""
    result = run_gate(load="0.00", threshold=threshold)
    assert result.returncode == 0, result.stderr
    assert "warning" not in result.stderr.lower(), result.stderr


@pytest.mark.parametrize("threshold", ["abc", ".", ".5", "5.", "1.2.3", "-1", " 5", "1..2"])
def test_load_check_malformed_threshold_warns_and_allows(threshold: str) -> None:
    """Malformed thresholds warn and allow immediately, even under a high load."""
    result = run_gate(load="50", threshold=threshold)
    assert result.returncode == 0, result.stderr
    assert "warning" in result.stderr.lower(), result.stderr
    assert sleep_count(result) == 0, result.stderr


def test_load_check_malformed_wait_falls_back_to_default() -> None:
    """A malformed wait warns and falls back to a 600 second timeout."""
    result = run_gate(load="5.00", threshold="1", wait="abc")
    assert result.returncode == 1, result.stderr
    assert "warning" in result.stderr.lower(), result.stderr
    assert "OVERSOLVED_MAX_LOAD_WAIT" in result.stderr, result.stderr
    assert sleep_count(result) == 60, result.stderr
    assert "waited 600s" in result.stderr, result.stderr


def test_load_check_waits_until_load_drops(monkeypatch: pytest.MonkeyPatch) -> None:
    """An unset wait keeps polling until the load drops below the threshold."""
    counter = REPO_ROOT / "tmp" / f"load-gate-counter-{os.getpid()}.txt"
    counter.parent.mkdir(exist_ok=True)
    counter.write_text("0")
    monkeypatch.setenv("LOAD_GATE_COUNTER", str(counter))
    try:
        result = run_gate(load=None, threshold="1", prelude=LOAD_DROPS_AFTER_TWO_POLLS)
    finally:
        counter.unlink(missing_ok=True)

    assert result.returncode == 0, result.stderr
    assert sleep_count(result) == 2, result.stderr
    assert "proceeding after 20s" in result.stderr, result.stderr


@pytest.mark.skipif(not Path("/proc/loadavg").exists(), reason="needs /proc/loadavg")
def test_load_check_real_proc_smoke() -> None:
    """The real load and sleep seams are defined and a high threshold passes."""
    prelude = (
        'probe=$(load_gate_avg)\n'
        'if ! [[ "$probe" =~ ^[0-9]+(\\.[0-9]+)?$ ]]; then\n'
        '  echo "unreadable real load: $probe" >&2\n'
        "  exit 1\n"
        "fi\n"
        "declare -F load_check load_gate_avg load_gate_sleep"
    )
    result = run_gate(load=None, threshold="999", fake_sleep=False, prelude=prelude)
    assert result.returncode == 0, result.stderr
    assert {"load_check", "load_gate_avg", "load_gate_sleep"} <= set(result.stdout.split()), result.stdout
