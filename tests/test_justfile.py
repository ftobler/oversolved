"""Pin the justfile's `just --list` descriptions.

`just` takes the single comment line directly above a recipe (attributes may sit
between) as its description. A long explanation written straight above a
recipe therefore leaks its last line into the listing ("# suite skips
silently."), so every recipe keeps its explanation in a separate block and a
one-line summary of its own.
"""

import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent.parent

# A recipe header starts at column 0; `name := value` assignments and `set`
# lines are not recipes.
RECIPE = re.compile(r"^([a-z][a-z0-9-]*)(?: [^:]*)?:(?!=)")


def recipe_docs() -> dict[str, list[str]]:
    """Map each recipe to the comment block directly above it."""
    lines = (ROOT / "justfile").read_text().splitlines()
    docs: dict[str, list[str]] = {}
    for i, line in enumerate(lines):
        match = RECIPE.match(line)
        if not match or line.startswith("set "):
            continue
        j = i - 1
        while j >= 0 and lines[j].startswith("["):
            j -= 1
        block: list[str] = []
        while j >= 0 and lines[j].startswith("#"):
            block.insert(0, lines[j])
            j -= 1
        docs[match.group(1)] = block
    return docs


def test_recipes_are_found() -> None:
    # Guards the parser itself: a regex that matched nothing would pass the
    # description test vacuously.
    docs = recipe_docs()
    assert {
        "dev", "python", "frontend", "wasm", "install", "fuzz",
        "help", "check", "vitest", "serve", "install-wasm-pack",
    } <= docs.keys()


def test_every_recipe_has_a_one_line_summary() -> None:
    bad = []
    for name, block in recipe_docs().items():
        if len(block) != 1:
            bad.append(f"{name}: {len(block)} comment lines directly above it")
            continue
        text = block[0].removeprefix("# ")
        if not (text[:1].isupper() and text.endswith(".")):
            bad.append(f"{name}: {text!r} is not a sentence")
    assert not bad, (
        "each recipe needs exactly one summary comment line, a sentence, with any "
        "longer explanation in its own block above a blank line:\n" + "\n".join(bad)
    )


def recipe_body(name: str) -> str:
    """The recipe's lines up to the first blank line."""
    lines = (ROOT / "justfile").read_text().splitlines()
    start = lines.index(f"{name}:")
    body: list[str] = []
    for line in lines[start + 1:]:
        if not line.strip():
            break
        body.append(line)
    return "\n".join(body)


def first_recipe() -> str:
    """The recipe a bare `just` runs: the first one in file order.

    `just` 1.40.0 predates the `[default]` attribute, so file order is the
    portable way to choose the no-argument recipe.
    """
    for line in (ROOT / "justfile").read_text().splitlines():
        match = RECIPE.match(line)
        if match and not line.startswith("set "):
            return match.group(1)
    raise AssertionError("the justfile declares no recipes")


def test_bare_just_lists_recipes() -> None:
    """A bare `just` must list the recipes, not start the dev server.

    It used to run `dev`, so the user typing `just` got the app and an agent
    typing `just` got a server that never exits. `help` is the first recipe and
    the only one that is safe to run by accident.
    """
    name = first_recipe()
    assert name == "help", f"a bare `just` would run `{name}`, not `help`"
    assert recipe_body(name).strip() == "@just --list", "`help` no longer runs `just --list`"


def test_renamed_recipes_keep_private_aliases() -> None:
    """The renamed recipes keep their old names working, hidden from `--list`.

    Scripts and notes written before the rename still call them, and the old
    name is a compatibility alias, not a second implementation to keep in sync.
    """
    lines = (ROOT / "justfile").read_text().splitlines()
    for old, new in (
        ("default", "check"),
        ("frontend-test", "vitest"),
        ("static", "serve"),
        ("install-wasm", "install-wasm-pack"),
    ):
        alias = f"alias {old} := {new}"
        assert alias in lines, f"the justfile no longer aliases `{old}` to `{new}`"
        index = lines.index(alias)
        assert lines[index - 1] == "[private]", f"`{old}` is listed again; put `[private]` above its alias"
        assert not any(line.startswith(f"{old}:") for line in lines), f"`{old}` is a recipe header again"


def test_rust_recipe_runs_every_ci_rust_gate() -> None:
    """`just rust` mirrors CI's rust job, format check included.

    A branch once went green on rust-test and rust-lint alone and failed CI on
    `cargo fmt --check`, so the aggregate pins all three.
    """
    text = recipe_body("rust")
    for command in ("just rust-fmt", "just rust-lint", "just rust-test"):
        assert command in text, f"`just rust` no longer runs `{command}`"
    assert "just rust &&" in recipe_body("check"), "`just check` no longer runs `just rust`"


def test_worktree_copies_the_solver_wasm_instead_of_linking_it() -> None:
    """A worktree owns its solver build; only the dependencies are shared.

    The WASM outputs were symlinked to the main tree, so a branch's `just wasm`
    replaced the solver every other tree's gates ran against. The copy list
    must name every output `just wasm` writes, and the link list none of them.
    """
    justfile = (ROOT / "justfile").read_text()
    body = justfile[justfile.index("worktree topic:"):].split("\n\n", 1)[0]
    link_line = next(line for line in body.splitlines() if "for dep in" in line)
    copy_line = next(line for line in body.splitlines() if "for out in" in line)
    outputs = (
        "sketch-solver/pkg ", "sketch-solver/pkg-node", "mate-solver/pkg ",
        "mate-solver/pkg-node", "frontend/public/wasm",
    )
    for out in outputs:
        assert out in copy_line + " ", f"`just worktree` no longer copies {out.strip()}"
        assert out.strip() not in link_line, f"`just worktree` links the build output {out.strip()}"
    # `just wasm` resolves wasm-pack under the tree's own tmp/, so the tool
    # must be linked or a worktree cannot rebuild its copy at all.
    assert "tmp/tools" in link_line
    assert "wasm_pack := justfile_directory()" in justfile


def test_fuzz_recipe_is_the_full_main_gate_suite() -> None:
    """`just fuzz` is the local aggregate of the main-gate suite.

    CI does not call it: the `fuzz` job runs the three sub-recipes as separate
    steps, so each suite reports its own status and duration. This pins that
    the aggregate still runs each of them at its main-gate size.
    """
    lines = (ROOT / "justfile").read_text().splitlines()
    start = lines.index("fuzz:")
    body: list[str] = []
    for line in lines[start + 1:]:
        if not line.strip():
            break
        body.append(line)
    text = "\n".join(body)
    for command in ("just fuzz-session 200 40", "just action-matrix", "just fuzz-geometry 1500 4"):
        assert command in text, f"`just fuzz` no longer runs `{command}`"


def test_occt_recipes_drive_the_one_gitignored_checkout() -> None:
    """The OCCT build repo has one home: external/oversolved-occt in the main tree.

    It lived in scratch/ before, a place nothing pointed at. The recipes must
    resolve the main tree (a worktree shares the one checkout rather than
    cloning its own), and the directory must stay out of this repo.
    """
    justfile = (ROOT / "justfile").read_text()
    for header in ("occt-repo:", "occt +args:", "occt-diff:"):
        body = justfile[justfile.index(f"\n{header}"):].split("\n\n", 1)[0]
        assert "--git-common-dir" in body, f"`{header}` does not resolve the main tree"
        assert "external/oversolved-occt" in body, f"`{header}` does not use external/oversolved-occt"
    ignored = (ROOT / ".gitignore").read_text().splitlines()
    assert "external/" in ignored, "external/ (the sibling repo checkouts) is not gitignored"


def test_docs_name_no_retired_recipe() -> None:
    """Docs must use the current recipe names; the old ones are hidden aliases.

    The old names keep working, so nothing breaks, but a doc written from
    memory of them sends the next reader to a name `just --list` never shows.
    `install-wasm` is matched only when a non-dash follows, so the current
    `install-wasm-pack` passes.
    """
    retired = (
        "just default",
        "just frontend-test",
        "just static",
        "just install-wasm",
    )
    paths = [ROOT / "AGENTS.md", ROOT / "README.md", *sorted((ROOT / "docs").glob("*.md"))]
    stale = []
    for path in paths:
        text = path.read_text()
        for phrase in retired:
            pattern = re.compile(re.escape(phrase) + r"(?!-)")
            if pattern.search(text):
                stale.append(f"{path.relative_to(ROOT)}: {phrase!r}")
    assert not stale, (
        "these docs still name a retired recipe; the current name is what "
        "`just --list` shows:\n" + "\n".join(stale)
    )
