"""Keep the OpenCode MCP config a faithful translation of .mcp.json.

The two agent harnesses read different files: Claude Code reads `.mcp.json`,
OpenCode reads `mcp.servers` inside `opencode.json(c)`. This repo keeps the one
definition in `.mcp.json` (committed) and provisions the OpenCode copy into
`.opencode/opencode.json` from it, so a server added for one harness lands in
the other too instead of being configured twice.

Translation rules:
- a `command` entry becomes `{"type": "local", "command": [command, *args]}`,
  with `env` renamed to `environment` and `cwd` copied through;
- a `url` entry becomes `{"type": "remote", "url": ...}` with `headers` copied;
- any other key is an error rather than a silent drop.

Relative commands and paths are copied through verbatim: both harnesses
resolve them against the workspace root. `${VAR}` references are copied
verbatim too, not translated: Claude Code expands them at startup while
OpenCode does not expand shell expressions in JSON strings (it uses
`{env:NAME}` instead), so a hit is reported as a warning.

Usage:
    python oversolved/mcp_config.py --check   # fail on drift (the default)
    python oversolved/mcp_config.py --write   # provision .opencode/opencode.json
"""

import argparse
import json
import pathlib
import re
import sys
from collections.abc import Iterator
from typing import Any

ROOT = pathlib.Path(__file__).resolve().parent.parent
CLAUDE_CONFIG = ROOT / ".mcp.json"
OPENCODE_CONFIG = ROOT / ".opencode" / "opencode.json"
OPENCODE_SCHEMA = "https://opencode.ai/config.json"

# The keys the translator understands per entry shape. An unknown key fails
# the run rather than being dropped: a field one harness grows must not
# silently disappear from the other's copy.
_LOCAL_KEYS = {"command", "args", "env", "cwd", "type"}
_REMOTE_KEYS = {"url", "headers", "type"}
_REMOTE_TYPES = {"sse", "http", "streamable-http"}

# Claude Code expands ${VAR} in commands, args and env values at startup.
# OpenCode does not, so such values are copied verbatim and warned about.
_SHELL_REF = re.compile(r"\$\{")


def _require_str(value: Any, where: str) -> str:
    if not isinstance(value, str) or not value:
        raise ValueError(f"{where}: expected a non-empty string, got {value!r}")
    return value


def _require_dict(value: Any, where: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError(f"{where}: expected an object, got {value!r}")
    return value


def _translate_local(name: str, entry: dict[str, Any], keys: set[str]) -> dict[str, Any]:
    unknown = keys - _LOCAL_KEYS
    if unknown:
        raise ValueError(f"{name}: unsupported keys for a local server: {sorted(unknown)}")
    if entry.get("type", "stdio") != "stdio":
        raise ValueError(f"{name}: type {entry['type']!r} is not stdio; OpenCode local servers run over stdio")
    args = entry.get("args", [])
    if not isinstance(args, list) or not all(isinstance(arg, str) for arg in args):
        raise ValueError(f"{name}.args: expected a list of strings")
    out: dict[str, Any] = {"type": "local", "command": [_require_str(entry["command"], f"{name}.command"), *args]}
    env = entry.get("env")
    if env is not None:
        out["environment"] = _require_dict(env, f"{name}.env")
    cwd = entry.get("cwd")
    if cwd is not None:
        out["cwd"] = _require_str(cwd, f"{name}.cwd")
    return out


def _translate_remote(name: str, entry: dict[str, Any], keys: set[str]) -> dict[str, Any]:
    unknown = keys - _REMOTE_KEYS
    if unknown:
        raise ValueError(f"{name}: unsupported keys for a remote server: {sorted(unknown)}")
    if entry.get("type") is not None and entry["type"] not in _REMOTE_TYPES:
        raise ValueError(f"{name}: type {entry['type']!r} is not a remote transport OpenCode speaks (sse, http, streamable-http)")
    out: dict[str, Any] = {"type": "remote", "url": _require_str(entry["url"], f"{name}.url")}
    headers = entry.get("headers")
    if headers is not None:
        out["headers"] = _require_dict(headers, f"{name}.headers")
    return out


def translate_entry(name: str, entry: Any) -> dict[str, Any]:
    """Translate one Claude Code server entry into its OpenCode shape."""
    entry = _require_dict(entry, name)
    keys = set(entry)
    if "url" in keys:
        return _translate_remote(name, entry, keys)
    if "command" in keys:
        return _translate_local(name, entry, keys)
    raise ValueError(f"{name}: an entry needs either command (local) or url (remote)")


def translate_all(claude: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Translate every entry of a parsed .mcp.json document."""
    servers = claude.get("mcpServers")
    if not isinstance(servers, dict):
        raise ValueError(".mcp.json: expected an mcpServers object")
    return {name: translate_entry(name, entry) for name, entry in servers.items()}


def _walk_strings(value: Any) -> Iterator[str]:
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from _walk_strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from _walk_strings(item)


def shell_ref_warnings(expected: dict[str, dict[str, Any]]) -> list[str]:
    """Report every ${...} reference the translation cannot honor.

    OpenCode does not expand shell expressions in JSON strings, so the value
    reaches the harness verbatim; the warning names the `{env:NAME}` form it
    would have to be written in by hand."""
    warnings = []
    for name, entry in expected.items():
        for text in _walk_strings(entry):
            if _SHELL_REF.search(text):
                warnings.append(
                    f"{name}: {text!r} carries a ${{...}} reference; OpenCode does not expand shell "
                    "expressions in JSON strings (write {env:NAME} by hand if that is what is meant)"
                )
    return warnings


def find_drift(expected: dict[str, dict[str, Any]], config: dict[str, Any]) -> list[str]:
    """Report every expected server that is missing or differs in the OpenCode config.

    Extra servers in the OpenCode config are left alone: they are OpenCode-only
    additions, not drift. Upsert semantics mean a server removed from .mcp.json
    also stays until deleted by hand, since absence proves nothing about which
    side an entry was born on."""
    mcp = config.get("mcp")
    servers = mcp.get("servers") if isinstance(mcp, dict) else None
    if not isinstance(servers, dict):
        servers = {}
    issues = []
    for name, want in expected.items():
        got = servers.get(name)
        if got is None:
            issues.append(f"{name}: missing from the OpenCode config")
        elif got != want:
            issues.append(
                f"{name}: differs (.mcp.json translates to {json.dumps(want, sort_keys=True)}, "
                f"the config holds {json.dumps(got, sort_keys=True)})"
            )
    return issues


def build_config(existing: dict[str, Any] | None, expected: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """Merge the translated servers into an OpenCode config, keeping everything else.

    A file that does not exist yet gets the schema hint; an existing file keeps
    its own top-level keys and its servers that .mcp.json does not name."""
    if existing is None:
        return {"$schema": OPENCODE_SCHEMA, "mcp": {"servers": dict(expected)}}
    config = dict(existing)
    mcp = dict(config["mcp"]) if isinstance(config.get("mcp"), dict) else {}
    servers = dict(mcp["servers"]) if isinstance(mcp.get("servers"), dict) else {}
    for name, entry in expected.items():
        servers[name] = entry
    mcp["servers"] = servers
    config["mcp"] = mcp
    return config


def _load_json(path: pathlib.Path, what: str) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text())
    except FileNotFoundError:
        raise ValueError(f"{what}: {path} does not exist")
    except json.JSONDecodeError as err:
        raise ValueError(f"{what}: {path} is not valid JSON ({err})")
    if not isinstance(data, dict):
        raise ValueError(f"{what}: {path} must hold a JSON object")
    return data


def _check(expected: dict[str, dict[str, Any]]) -> int:
    config: dict[str, Any] = {}
    if OPENCODE_CONFIG.exists():
        try:
            config = _load_json(OPENCODE_CONFIG, "the OpenCode config")
        except ValueError as err:
            print(f"error: {err}", file=sys.stderr)
            return 1
    issues = find_drift(expected, config)
    if issues:
        print(f"{OPENCODE_CONFIG.relative_to(ROOT)} drifted from {CLAUDE_CONFIG.relative_to(ROOT)}:", file=sys.stderr)
        for issue in issues:
            print(f"  - {issue}", file=sys.stderr)
        print("run `just mcp-config` to regenerate it", file=sys.stderr)
        return 1
    print(f"in sync: {len(expected)} server(s) match between {CLAUDE_CONFIG.name} and {OPENCODE_CONFIG.name}")
    return 0


def _write(expected: dict[str, dict[str, Any]]) -> int:
    existing: dict[str, Any] | None = None
    if OPENCODE_CONFIG.exists():
        try:
            existing = _load_json(OPENCODE_CONFIG, "the OpenCode config")
        except ValueError as err:
            print(f"error: {err}", file=sys.stderr)
            print("the sync writes plain JSON; fix or remove the file by hand first", file=sys.stderr)
            return 1
    text = json.dumps(build_config(existing, expected), indent=2) + "\n"
    if existing is not None and OPENCODE_CONFIG.read_text() == text:
        print(f"{OPENCODE_CONFIG.relative_to(ROOT)} already in sync")
        return 0
    OPENCODE_CONFIG.parent.mkdir(parents=True, exist_ok=True)
    OPENCODE_CONFIG.write_text(text)
    print(f"wrote {OPENCODE_CONFIG.relative_to(ROOT)}: {', '.join(sorted(expected))}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Translate .mcp.json into the OpenCode MCP config.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="fail when the OpenCode config drifted from .mcp.json (the default)")
    mode.add_argument("--write", action="store_true", help="provision the OpenCode config from .mcp.json")
    args = parser.parse_args(argv)

    try:
        expected = translate_all(_load_json(CLAUDE_CONFIG, ".mcp.json"))
    except ValueError as err:
        print(f"error: {err}", file=sys.stderr)
        return 1

    for warning in shell_ref_warnings(expected):
        print(f"warning: {warning}")

    return _write(expected) if args.write else _check(expected)


if __name__ == "__main__":
    sys.exit(main())
