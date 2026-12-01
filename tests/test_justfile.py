"""Pin the justfile's `just --list` descriptions.

`just` takes the single comment line directly above a recipe (attributes may sit
between) as its description. A long explanation written straight above a
recipe therefore leaks its last line into the listing ("# suite skips
silently."), so every recipe keeps its explanation in a separate block and a
one-line summary of its own.
"""

import json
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
    assert {"dev", "python", "frontend", "wasm", "install", "fuzz"} <= docs.keys()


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


def test_rust_recipe_runs_every_ci_rust_gate() -> None:
    """`just rust` mirrors CI's rust job, format check included.

    A branch once went green on rust-test and rust-lint alone and failed CI on
    `cargo fmt --check`, so the aggregate pins all three.
    """
    text = recipe_body("rust")
    for command in ("just rust-fmt", "just rust-lint", "just rust-test"):
        assert command in text, f"`just rust` no longer runs `{command}`"
    assert "just rust &&" in recipe_body("default"), "`just` no longer runs `just rust`"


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


def test_frontend_typechecks_before_vitest() -> None:
    """A type error must stop the gate before the slow vitest run.

    `npm run build` was the only type check and it runs last, so a type error
    surfaced only after the full vitest run, which strips types and never
    reports one.
    """
    body = recipe_body("frontend")
    assert "just typecheck" in body, "`just frontend` no longer runs `just typecheck`"
    assert body.index("just typecheck") < body.index("just frontend-test"), (
        "`just typecheck` runs after `just frontend-test`"
    )


def test_typecheck_uses_build_mode() -> None:
    """`tsc --noEmit` checks nothing here.

    The root frontend/tsconfig.json has `"files": []` and only `references`,
    so a plain `tsc --noEmit` sees no sources. Only `tsc -b` walks them.
    """
    body = recipe_body("typecheck")
    assert "tsc -b" in body, "`just typecheck` does not run `tsc -b`"
    assert "--noEmit" not in body, "`just typecheck` uses --noEmit, which checks nothing"


def test_tsbuildinfo_is_per_tree() -> None:
    """Build info must live in the tree's own tmp/, not the shared node_modules.

    `just worktree` symlinks frontend/node_modules to the main tree, so a
    tsBuildInfoFile under node_modules/ is written by whichever tree ran last
    and shared by all of them.
    """
    for name in ("tsconfig.app.json", "tsconfig.node.json", "tsconfig.scripts.json"):
        text = (ROOT / "frontend" / name).read_text()
        # The configs are JSONC; the comments here are whole-line and block.
        text = re.sub(r"/\*.*?\*/", "", text, flags=re.DOTALL)
        text = re.sub(r"(?m)^\s*//.*$", "", text)
        config = json.loads(text)
        path = config["compilerOptions"].get("tsBuildInfoFile")
        assert path, f"{name} does not set tsBuildInfoFile"
        assert "node_modules" not in path, (
            f"{name} writes build info into the shared node_modules: {path!r}"
        )
