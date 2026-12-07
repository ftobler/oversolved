"""The OpenCode MCP config is a translation of .mcp.json, and the gate catches drift.

Claude Code reads `.mcp.json`; OpenCode reads `mcp.servers` inside
`.opencode/opencode.json`. One definition in two formats: `just mcp-config`
provisions the OpenCode copy, and these tests fail when it drifts, the same
way `just icons-check` fails a stale SVG.
"""

import json
import pathlib
import subprocess
import sys

import pytest

from oversolved import mcp_config

ROOT = pathlib.Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "oversolved" / "mcp_config.py"


def _translate(servers: dict) -> dict:
    return mcp_config.translate_all({"mcpServers": servers})


def test_local_entry_translates() -> None:
    entry = mcp_config.translate_entry("webview", {"command": ".venv/bin/python", "args": ["oversolved/webview.py"]})
    assert entry == {"type": "local", "command": [".venv/bin/python", "oversolved/webview.py"]}


def test_local_entry_carries_env_and_cwd() -> None:
    entry = mcp_config.translate_entry(
        "x", {"command": "node", "args": ["server.ts"], "env": {"A": "1"}, "cwd": "."}
    )
    assert entry == {
        "type": "local",
        "command": ["node", "server.ts"],
        "environment": {"A": "1"},
        "cwd": ".",
    }


def test_remote_entry_translates() -> None:
    entry = mcp_config.translate_entry("x", {"url": "https://example.com/mcp", "headers": {"A": "b"}})
    assert entry == {"type": "remote", "url": "https://example.com/mcp", "headers": {"A": "b"}}


def test_entry_without_command_or_url_fails() -> None:
    with pytest.raises(ValueError, match="command.*url"):
        mcp_config.translate_entry("x", {"cwd": "."})


def test_unknown_keys_fail_instead_of_vanishing() -> None:
    with pytest.raises(ValueError, match="unsupported"):
        mcp_config.translate_entry("x", {"command": "node", "typo": 1})


def test_translate_all_needs_the_mcp_servers_key() -> None:
    with pytest.raises(ValueError, match="mcpServers"):
        mcp_config.translate_all({})


def test_shell_refs_are_warned_about_not_translated() -> None:
    expected = _translate({"x": {"command": "node", "env": {"HOME": "${HOME}"}}})
    warnings = mcp_config.shell_ref_warnings(expected)
    assert len(warnings) == 1
    assert "${HOME}" in warnings[0]
    # The value still reaches OpenCode verbatim; the warning is the only signal.
    assert expected["x"]["environment"] == {"HOME": "${HOME}"}


def test_drift_flags_missing_and_changed() -> None:
    expected = _translate({"a": {"command": "a"}, "b": {"command": "b"}})
    config = {
        "mcp": {
            "servers": {
                "a": expected["a"],
                "b": {"type": "local", "command": ["old"]},
                "extra": {"type": "local", "command": ["x"]},
            }
        }
    }
    issues = mcp_config.find_drift(expected, config)
    assert len(issues) == 1
    assert "b" in issues[0]
    # An OpenCode-only server is not drift.
    assert mcp_config.find_drift(expected, {"mcp": {"servers": {**expected, "extra": {"type": "local", "command": ["x"]}}}}) == []


def test_missing_server_is_drift() -> None:
    expected = _translate({"a": {"command": "a"}})
    issues = mcp_config.find_drift(expected, {})
    assert len(issues) == 1
    assert "missing" in issues[0]


def test_build_config_keeps_other_settings() -> None:
    expected = _translate({"a": {"command": "a"}})
    existing = {"theme": "dark", "mcp": {"timeout": {"startup": 10}, "servers": {"old": {"type": "local", "command": ["old"]}}}}
    config = mcp_config.build_config(existing, expected)
    assert config["theme"] == "dark"
    assert config["mcp"]["timeout"] == {"startup": 10}
    assert config["mcp"]["servers"]["old"] == {"type": "local", "command": ["old"]}
    assert config["mcp"]["servers"]["a"] == expected["a"]


def test_build_config_creates_the_schema_when_new() -> None:
    fresh = mcp_config.build_config(None, _translate({"a": {"command": "a"}}))
    assert fresh["$schema"] == mcp_config.OPENCODE_SCHEMA


def _run_cli(*flags: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run([sys.executable, str(SCRIPT), *flags], capture_output=True, text=True, cwd=ROOT)


def test_cli_check_passes_on_the_repo() -> None:
    result = _run_cli("--check")
    assert result.returncode == 0, result.stdout + result.stderr


def test_cli_default_mode_is_check() -> None:
    result = _run_cli()
    assert result.returncode == 0, result.stdout + result.stderr


def test_cli_rejects_both_modes() -> None:
    result = _run_cli("--check", "--write")
    assert result.returncode == 2


def test_repo_opencode_config_is_in_sync() -> None:
    """The regular pytest guard: the committed OpenCode config matches .mcp.json."""
    claude = json.loads((ROOT / ".mcp.json").read_text())
    expected = mcp_config.translate_all(claude)
    opencode_path = ROOT / ".opencode" / "opencode.json"
    assert opencode_path.exists(), "run `just mcp-config` to provision it"
    config = json.loads(opencode_path.read_text())
    assert mcp_config.find_drift(expected, config) == []
