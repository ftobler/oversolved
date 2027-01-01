"""Pin the justfile's `just --list` descriptions.

`just` takes the single comment line directly above a recipe (attributes may sit
between) as its description. A long explanation written straight above a
recipe therefore leaks its last line into the listing ("# suite skips
silently."), so every recipe keeps its explanation in a separate block and a
one-line summary of its own.
"""

import json
import os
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
    assert {
        "dev", "python", "app", "wasm", "install", "fuzz",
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
        ("app-test", "vitest"),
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


def test_frontend_gate_never_writes_icons() -> None:
    """A gate must name a stale icon, not repair it.

    `just app` used to run `just icons`, which rewrote the working tree
    before anyone could see the diff, so a forgotten regeneration went green.
    """
    body = recipe_body("app")
    assert "just icons-check" in body, "`just app` no longer checks the icon SVGs"
    assert "just icons " not in body and "just icons &&" not in body, (
        "`just app` regenerates the icon SVGs in place"
    )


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
        "mate-solver/pkg-node", "doc-wasm/pkg ", "doc-wasm/pkg-node",
        "app/public/wasm",
    )
    for out in outputs:
        assert out in copy_line + " ", f"`just worktree` no longer copies {out.strip()}"
        assert out.strip() not in link_line, f"`just worktree` links the build output {out.strip()}"
    # `just wasm` resolves wasm-pack under the tree's own tmp/, so the tool
    # must be linked or a worktree cannot rebuild its copy at all.
    assert "tmp/tools" in link_line
    assert "wasm_pack := justfile_directory()" in justfile


def test_only_the_everyday_wasm_build_skips_wasm_opt() -> None:
    """`just wasm` skips wasm-opt, `just wasm-release` builds what CI builds.

    Both go through one recipe, so the six builds cannot drift apart. The fuzz
    oracle belongs to the sketch node package alone and must never ship.
    """
    assert recipe_body("wasm").strip() == "@just wasm-build --no-opt"
    assert recipe_body("wasm-release").strip() == "@just wasm-build"
    body = recipe_body("wasm-build")
    builds = [line for line in body.splitlines() if "{{wasm_pack}} build" in line]
    targets = {
        (crate, target, out)
        for crate in ("sketch-solver", "mate-solver", "doc-wasm")
        for target, out in (("web", "pkg"), ("nodejs", "pkg-node"))
    }
    found = set()
    for line in builds:
        match = re.search(r"cd (\S+) && .* --target (\S+) --out-dir (\S+) --release \{\{flags\}\}", line)
        assert match, f"this build ignores the shared flags: {line.strip()}"
        build = (match.group(1), match.group(2), match.group(3))
        found.add(build)
        fuzz = build == ("sketch-solver", "nodejs", "pkg-node")
        assert ("-- --features fuzz" in line) == fuzz, f"wrong features: {line.strip()}"
    assert found == targets
    assert len(builds) == len(targets)
    assert "--no-opt" not in body
    assert "node scripts/copyWasm.mjs" in body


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


DURATION = re.compile(
    r"\b\d+\s*(?:minutes?|min|hours?|seconds?|s)\b"
    r"|\b(?:an|half an) hour\b"
    r"|\b(?:seconds?|minutes?|hours?)\b",
    re.IGNORECASE,
)


def test_justfile_states_no_durations() -> None:
    """Durations drift: the fuzz block claimed "roughly an hour" for a run that
    takes minutes.

    AGENTS.md (Fuzz Suite) owns the figure and the CI wiring; the justfile
    points there instead of keeping a copy nothing checks. A timeout is not a
    run time, so a line that also names the kill or the timeout keeps its
    number.
    """
    offenders = []
    for line in (ROOT / "justfile").read_text().splitlines():
        if not line.lstrip().startswith("#") or DURATION.search(line) is None:
            continue
        if "kill" in line or "timeout" in line:
            continue
        offenders.append(line.strip())
    assert not offenders, (
        "durations live in AGENTS.md (Fuzz Suite); the justfile points there:\n"
        + "\n".join(offenders)
    )


# The header index groups recipes by area; `just --list` is one flat alphabetical
# list. Words below are the group headings and the prose around them, the rest
# of a row is expected to name a recipe.
INDEX_ROW = re.compile(r"^#\s{3,}")
INDEX_PROSE = {
    "everyday", "gates", "assets", "setup", "cleanup",
    "the", "full", "main-gate", "suite", "repo", "recipes",
}


def test_header_index_names_real_recipes() -> None:
    """A renamed recipe must fail here, not linger as a stale index entry.

    The header index is the only grouped view of the recipes (`just --list`
    cannot show the areas), so it stays; this pins it to the real names.
    """
    lines = (ROOT / "justfile").read_text().splitlines()
    rows: list[str] = []
    for line in lines:
        if INDEX_ROW.match(line):
            rows.append(line)
        elif rows:
            break
    assert rows, "the justfile header no longer has the grouped recipe index"
    words = {word for row in rows for word in re.findall(r"[a-z][a-z0-9-]*", row)}
    recipes = recipe_docs().keys()
    assert len(words & recipes) >= 12, "the header index names almost no recipes"
    stale = sorted(word for word in words - recipes if word not in INDEX_PROSE)
    assert not stale, (
        "the header index names recipes that do not exist (a rename left it "
        "stale, or the prose word belongs in INDEX_PROSE): " + ", ".join(stale)
    )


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


def test_clean_never_walks_other_trees() -> None:
    """`just clean` must not reach into another tree's state.

    The main tree holds .worktrees/* (each a live worktree), external/ (the
    separate OCCT build repo), .venv and app/node_modules. A walk that
    entered them deleted caches in every tree from one clean.
    """
    body = recipe_body("clean")
    assert "-prune" in body, "`just clean` walks the whole tree"
    for pruned in (".worktrees", "external", "feature", ".venv", "app/node_modules"):
        assert f"-path ./{pruned}" in body, f"`just clean` no longer prunes {pruned}"


def test_clean_keeps_the_occt_release() -> None:
    """The OCCT release is a download, not a build output of this tree.

    In the main tree every worktree links to app/public/occ, so one clean
    there broke every worktree's real-kernel gates; only deepclean removes it.
    """
    assert "app/public/occ" not in recipe_body("clean")
    assert "app/public/occ" in recipe_body("deepclean")


def test_clean_does_not_silence_errors() -> None:
    """A failed delete must fail the recipe, not look like success."""
    body = recipe_body("clean")
    assert "2>/dev/null" not in body
    assert "; true" not in body
    assert "|| true" not in body


def test_deepclean_refuses_with_worktrees() -> None:
    """Removing the shared dependencies while worktrees exist needs FORCE=1."""
    body = recipe_body("deepclean")
    assert ".worktrees" in body
    assert "FORCE" in body
    assert "exit 1" in body, "`just deepclean` no longer refuses when worktrees exist"
    assert "FORCE:-0" in body, "`just deepclean` no longer defaults the guard to refuse"


def test_docs_name_no_retired_recipe() -> None:
    """Docs must use the current recipe names; the old ones are hidden aliases.

    The old names keep working, so nothing breaks, but a doc written from
    memory of them sends the next reader to a name `just --list` never shows.
    `install-wasm` is matched only when a non-dash follows, so the current
    `install-wasm-pack` passes.
    """
    retired = (
        "just default",
        "just app-test",
        "just static",
        "just install-wasm",
    )
    paths = [
        ROOT / "AGENTS.md",
        ROOT / "README.md",
        ROOT / "code_guideline.md",
        ROOT / "app" / "README.md",
        *(path for path in sorted((ROOT / "docs").glob("*.md")) if path.name != "notes.md"),
    ]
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
        "wasm-build": ("CARGO_BUILD_JOBS", "BINARYEN_CORES"),
        "install-wasm-pack": ("CARGO_BUILD_JOBS",),
    }
    for name, limits in sized.items():
        body = recipe_body(name)
        assert "machine_budget" in body or "OVERSOLVED_CPUS" in body, (
            f"`{name}` runs cargo without the machine budget"
        )
        for limit in limits:
            assert limit in body, f"`{name}` does not size {limit} from the budget"


def test_fuzz_widths_follow_the_machine_budget() -> None:
    """The sharded sweeps size themselves from the budget or the host's CPUs.

    `shardSeeds` splits indices round robin, so every document or seed is still
    covered for any count. A set budget is the shard count directly and half the
    host's CPUs is only the default, capped at the files on disk. The geometry
    pool keeps one core for the vitest fork the chains run under, so its width
    stays a ceiling.
    """
    for name in ("fuzz-session", "action-matrix"):
        body = recipe_body(name)
        assert "machine_budget" in body, f"`{name}` does not read the machine budget"
        assert "shard_count" in body, f"`{name}` does not size its shards from the budget"
    geometry = recipe_body("fuzz-geometry")
    assert "machine_budget" in geometry, "`fuzz-geometry` does not read the machine budget"
    assert "budget_width" in geometry, "`fuzz-geometry` does not clamp its width to the budget"


def test_no_machine_specs_in_comments() -> None:
    """The gates describe the code, never the box it last ran on.

    The per-fork measurements stay: they are about the tests, so the rule only
    flags a RAM figure on a line that does not talk about forks.
    """
    files = (
        ROOT / "justfile",
        ROOT / "machine-budget.sh",
        ROOT / "app" / "vitest.config.ts",
        ROOT / "app" / "scripts" / "forkBudget.mjs",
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


def test_mcpbridge_recipe_prints_the_token_directly() -> None:
    """Everyday recipe beside dev; no npm banner and no tee into tmp/."""
    body = recipe_body("mcpbridge")
    assert "node --experimental-strip-types --import=./scripts/driveCli.register.mjs scripts/mcpBridge.ts" in body
    assert "npm" not in body, "`just mcpbridge` must not print an npm banner before the connection string"
    assert "tee" not in body, "`just mcpbridge` must not tee stdout; the token would land in tmp/"
    assert 'working-directory: "app"' in (ROOT / "justfile").read_text().split("mcpbridge:\n")[0][-120:]


def test_frontend_typechecks_before_vitest() -> None:
    """A type error must stop the gate before the slow vitest run.

    `npm run build` was the only type check and it runs last, so a type error
    surfaced only after the full vitest run, which strips types and never
    reports one.
    """
    body = recipe_body("app")
    assert "just typecheck" in body, "`just app` no longer runs `just typecheck`"
    assert body.index("just typecheck") < body.index("just vitest"), (
        "`just typecheck` runs after `just vitest`"
    )


def test_typecheck_uses_build_mode() -> None:
    """`tsc --noEmit` checks nothing here.

    The root app/tsconfig.json has `"files": []` and only `references`,
    so a plain `tsc --noEmit` sees no sources. Only `tsc -b` walks them.
    """
    body = recipe_body("typecheck")
    assert "tsc -b" in body, "`just typecheck` does not run `tsc -b`"
    assert "--noEmit" not in body, "`just typecheck` uses --noEmit, which checks nothing"


def test_tsbuildinfo_is_per_tree() -> None:
    """Build info must live in the tree's own tmp/, not the shared node_modules.

    `just worktree` symlinks app/node_modules to the main tree, so a
    tsBuildInfoFile under node_modules/ is written by whichever tree ran last
    and shared by all of them.
    """
    for name in ("tsconfig.app.json", "tsconfig.node.json", "tsconfig.scripts.json"):
        text = (ROOT / "app" / name).read_text()
        # The configs are JSONC; the comments here are whole-line and block.
        text = re.sub(r"/\*.*?\*/", "", text, flags=re.DOTALL)
        text = re.sub(r"(?m)^\s*//.*$", "", text)
        config = json.loads(text)
        path = config["compilerOptions"].get("tsBuildInfoFile")
        assert path, f"{name} does not set tsBuildInfoFile"
        expected = f"../tmp/tsbuildinfo/{name.removesuffix('.json')}.tsbuildinfo"
        assert path == expected, (
            f"{name} keeps its build info outside this tree's tmp/: {path!r}"
        )


def test_machine_budget_helper_never_raises_a_width() -> None:
    """Pin what the sourced helpers do, not just that a recipe names them.

    A bug in `machine-budget.sh` silently resizes every gate, and the textual
    guards above cannot see one: the export must never raise a requested width,
    an explicit tool variable wins, and an invalid budget warns once and leaves
    the default. `shard_count` instead takes a valid budget directly and falls
    back to half the host's CPUs, capped at the shard files. The script runs
    under the recipes' own shell flags.
    """
    width_script = (
        '. ./machine-budget.sh CARGO_BUILD_JOBS RUST_TEST_THREADS\n'
        'printf "%s|%s|%s|%s|%s" "${CARGO_BUILD_JOBS-}" "${RUST_TEST_THREADS-}" '
        '"$(budget_width 8)" "$(budget_width 4 4 1)" "$(budget_width "" 4)"\n'
    )
    shard_script = (
        '. ./machine-budget.sh\n'
        'printf "%s|%s|%s|%s" "$(shard_count "" 18)" "$(shard_count 7 18)" '
        '"$(shard_count "" 4)" "$(shard_count "" 1)"\n'
    )

    def run(script: str, **overrides: str) -> subprocess.CompletedProcess[str]:
        env = {
            key: value
            for key, value in os.environ.items()
            if key not in {"OVERSOLVED_CPUS", "CARGO_BUILD_JOBS", "RUST_TEST_THREADS"}
        }
        env.update(overrides)
        return subprocess.run(
            ["bash", "-cuo", "pipefail", script],
            cwd=ROOT,
            env=env,
            capture_output=True,
            text=True,
        )

    unset = run(width_script)
    assert unset.stdout == "||8|4|4", unset.stdout
    assert unset.stderr == ""
    budget = run(width_script, OVERSOLVED_CPUS="2")
    assert budget.stdout == "2|2|2|1|2", budget.stdout
    explicit = run(width_script, OVERSOLVED_CPUS="2", CARGO_BUILD_JOBS="1")
    assert explicit.stdout == "1|2|2|1|2", explicit.stdout
    invalid = run(width_script, OVERSOLVED_CPUS="abc")
    assert invalid.stdout == "||8|4|4", invalid.stdout
    assert "warning" in invalid.stderr and "OVERSOLVED_CPUS" in invalid.stderr

    # `nproc` follows the Linux affinity mask, like os.availableParallelism().
    cpus = len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else (os.cpu_count() or 1)
    cpu_half = max(1, cpus // 2)
    expected_unset = f"{min(cpu_half, 18)}|7|{min(cpu_half, 4)}|1"
    shards = run(shard_script)
    assert shards.stdout == expected_unset, shards.stdout
    shard_budget = run(shard_script, OVERSOLVED_CPUS="2")
    assert shard_budget.stdout == "2|7|2|1", shard_budget.stdout
    shard_capped = run(shard_script, OVERSOLVED_CPUS="36")
    assert shard_capped.stdout == "18|7|4|1", shard_capped.stdout
    shard_invalid = run(shard_script, OVERSOLVED_CPUS="abc")
    assert shard_invalid.stdout == expected_unset, shard_invalid.stdout
    assert "warning" in shard_invalid.stderr and "OVERSOLVED_CPUS" in shard_invalid.stderr
