"""Pin the justfile's `just --list` descriptions.

`just` takes the single comment line directly above a recipe (attributes may sit
between) as its description. A long explanation written straight above a
recipe therefore leaks its last line into the listing ("# suite skips
silently."), so every recipe keeps its explanation in a separate block and a
one-line summary of its own.
"""

import pathlib
import re
import shutil
import subprocess

import pytest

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
    """The recipe's lines up to the first blank line.

    The header may carry arguments (`fuzz-sketch from to`), so it is matched by
    shape rather than by an exact `name:` line.
    """
    lines = (ROOT / "justfile").read_text().splitlines()
    header = re.compile(rf"^{re.escape(name)}(?: [^:]*)?:$")
    start = next(i for i, line in enumerate(lines) if header.match(line))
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


# ─── machine budget ───

# Host names and RAM figures belong to one machine, not to the gates; a comment
# that carries one is stale as soon as the runner changes.
HOST_SPECS = ("Raspberry", "Ryzen", "Xeon", "EPYC")


def test_justfile_loads_dotenv() -> None:
    """just reads the optional .env itself; nothing in the recipes sources it."""
    settings = [line.strip() for line in (ROOT / "justfile").read_text().splitlines()]
    assert "set dotenv-load" in settings


def test_dotenv_is_gitignored() -> None:
    """Machine config must never reach the repository.

    `git check-ignore` is the only honest answer to "is it ignored": a future
    `.gitignore` cleanup that drops the pattern would otherwise start offering
    one machine's budget for commit.
    """
    if shutil.which("git") is None:
        pytest.skip("git is unavailable")
    top = subprocess.run(
        ["git", "-C", str(ROOT), "rev-parse", "--show-toplevel"],
        capture_output=True,
        text=True,
    )
    if top.returncode != 0:
        pytest.skip("not a git checkout")
    result = subprocess.run(["git", "-C", str(ROOT), "check-ignore", "-q", ".env"])
    assert result.returncode == 0, ".env is not gitignored: the machine budget would be committable"


def test_cargo_recipes_honour_the_budget() -> None:
    """Every cargo invocation is capped to the machine budget.

    Nothing else caps cargo: each worktree compiles in its own target/ from
    scratch, so parallel gate runs would each compile at the machine's full
    width. The parsing lives in the shared helper, so a recipe only names the
    tool limits it wants sized.
    """
    helper = (ROOT / "machine-budget.sh").read_text()
    assert "OVERSOLVED_CPUS" in helper, "the shared budget helper no longer reads OVERSOLVED_CPUS"
    sized = {
        "rust-test": ("CARGO_BUILD_JOBS", "RUST_TEST_THREADS"),
        "rust-lint": ("CARGO_BUILD_JOBS",),
        "fuzz-sketch": ("CARGO_BUILD_JOBS", "RUST_TEST_THREADS"),
        "wasm": ("CARGO_BUILD_JOBS",),
        "install-wasm": ("CARGO_BUILD_JOBS",),
    }
    for name, limits in sized.items():
        body = recipe_body(name)
        assert "machine_budget" in body or "OVERSOLVED_CPUS" in body, (
            f"`{name}` runs cargo without the machine budget"
        )
        for limit in limits:
            assert limit in body, f"`{name}` does not size {limit} from the budget"


def test_fuzz_widths_clamp_to_the_budget() -> None:
    """The fuzz recipes take their width from the budget, never from a constant.

    Shard counts are safe to lower: `shardSeeds` splits indices round robin, so
    every document or seed is still covered for any count. The geometry pool
    keeps one core for the vitest fork the chains run under.
    """
    for name in ("fuzz-session", "action-matrix", "fuzz-geometry"):
        body = recipe_body(name)
        assert "machine_budget" in body, f"`{name}` does not read the machine budget"
        assert "budget_width" in body, f"`{name}` does not clamp its width to the budget"


def test_no_machine_specs_in_comments() -> None:
    """The gates describe the code, never the box it last ran on.

    The per-fork measurements stay: they are about the tests, so the rule only
    flags a RAM figure on a line that does not talk about forks.
    """
    files = (
        ROOT / "justfile",
        ROOT / "machine-budget.sh",
        ROOT / "frontend" / "vitest.config.ts",
        ROOT / "frontend" / "scripts" / "forkBudget.mjs",
    )
    offenders: list[str] = []
    for path in files:
        for number, line in enumerate(path.read_text().splitlines(), 1):
            where = f"{path.relative_to(ROOT)}:{number}"
            if re.search(r"\b\d+\s*GB\b", line) and "fork" not in line:
                offenders.append(f"{where}: {line.strip()}")
            for spec in HOST_SPECS:
                if spec in line:
                    offenders.append(f"{where}: names a host ({spec}): {line.strip()}")
    assert not offenders, (
        "the gates must not name one machine's specs; the budget and the defaults "
        "are how a run sizes itself:\n" + "\n".join(offenders)
    )
