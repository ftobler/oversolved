"""Test that the justfile aggregates integrate the load gate check."""

import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent.parent


def recipe_body(name: str) -> str:
    """The recipe's lines up to the first blank line."""
    lines = (ROOT / "justfile").read_text().splitlines()
    header = re.compile(rf"^{re.escape(name)}(?: [^:]*)?:$")
    try:
        start = next(i for i, line in enumerate(lines) if header.match(line))
    except StopIteration:
        raise AssertionError(f"recipe {name!r} not found in justfile")
    body: list[str] = []
    for line in lines[start + 1:]:
        if not line.strip():
            break
        body.append(line)
    return "\n".join(body)


def test_load_gate_integrated_in_aggregates() -> None:
    """Each aggregate recipe sources load-gate.sh and calls load_check before sub-gates."""
    # The five aggregate recipes that should have the load check
    aggregates = ["check", "python", "rust", "app", "fuzz"]

    for name in aggregates:
        body = recipe_body(name)
        # Each should source load-gate.sh and call load_check
        assert "{{load_gate}}" in body, f"{name} should source load-gate.sh"
        assert "load_check" in body, f"{name} should call load_check"
        # The pattern should be: . {{load_gate}} && load_check || exit 1
        assert ". {{load_gate}} && load_check || exit 1" in body, f"{name} should have correct load_check pattern"
