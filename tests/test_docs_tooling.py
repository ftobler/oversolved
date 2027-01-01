"""Regression guards for docs/tooling accuracy (review-18 AR findings).

These pin the doc/tooling invariants that the autonomous review caught as
stale or misleading, so a future drift re-fails here instead of silently
misleading a developer.
"""

import json
import pathlib
import re

import pytest

ROOT = pathlib.Path(__file__).resolve().parent.parent


def _read(rel: str) -> str:
    return (ROOT / rel).read_text()


def _squashed(text: str) -> str:
    """Prose wrapped at 80 columns, so compare after collapsing whitespace."""
    return " ".join(text.split())


def _mutation_example_count() -> int:
    text = _read("app/src/hooks/__tests__/mutationExamples.ts")
    start = text.index("export const MUTATION_EXAMPLES")
    end = text.index("\n}", start)
    return len(re.findall(r"^  [a-z][a-z0-9_]*: \{", text[start:end], re.M))


def _action_matrix() -> dict:
    return json.loads(_read("app/src/testing/actionMatrix/baseline.json"))


def _oracle_case_count() -> int:
    return sum(1 for path in (ROOT / "app" / "oracle").iterdir() if path.is_dir() and re.match(r"\d\d-", path.name))


# AR-M1 originally guarded one dead variable (OVERSOLVED_DB_PATH) in
# .env.example. The server teardown deleted that file along with every variable
# it described, so the guard is widened rather than dropped: the failure mode it
# caught -- documenting configuration nothing reads -- now applies to the whole
# surviving doc and tooling surface.
DEAD_SERVER_ENV_VARS = (
    "OVERSOLVED_DB_PATH",
    "OVERSOLVED_DB_DSN",
    "TEST_DB_DSN",
    "OVERSOLVED_ADMIN_PASSWORD",
    "OVERSOLVED_SESSION_COOKIE_SECURE",
    "OVERSOLVED_UPLOAD_DIR",
    "SOLVER_DAEMON_HOST",
    "GUNICORN_WORKERS",
)

DOC_AND_TOOLING_SURFACE = (
    "AGENTS.md",
    "code_guideline.md",
    "docs/setup.md",
    "docs/testing.md",
    "justfile",
    "pyproject.toml",
    ".github/workflows/ci-gitea.yaml",
    ".github/workflows/ci-github.yaml",
    ".github/workflows/pages-github.yaml",
)


def test_no_dead_server_env_vars_are_documented() -> None:
    stale = []
    for rel in DOC_AND_TOOLING_SURFACE:
        text = _read(rel)
        stale += [f"{rel}: {var}" for var in DEAD_SERVER_ENV_VARS if var in text]
    assert not stale, (
        "the app is browser-only; these variables configure a server that no "
        "longer exists:\n" + "\n".join(stale)
    )


def test_main_gate_is_named_fuzz_not_nightly() -> None:
    """The long suite is the `fuzz` job on every Gitea push and PR.

    It was called nightly before 83c82d2e; the schedule is gone. Prose that
    still says nightly sends the next reader looking for a job that does not
    exist. The job calls the three sweeps as separate steps so a failure and
    its duration are attributable without reading the aggregate log.
    """
    for rel in ("AGENTS.md", "docs/testing.md", ".github/workflows/ci-gitea.yaml"):
        assert "nightly" not in _read(rel).lower(), (
            f"{rel} calls the main-gate suite nightly; it is the `fuzz` job, "
            "gated only to Gitea and run on every push and PR."
        )
    ci = _read(".github/workflows/ci-gitea.yaml")
    start = ci.index("  fuzz:")
    body = ci[start:].split("\n  #", 1)[0]
    assert "if: github.server_url != 'https://github.com'" in body, (
        "the fuzz job lost the Gitea-only guard"
    )
    assert "refs/heads/" not in body, (
        "the fuzz job is branch-gated again; it runs on every Gitea push and PR"
    )
    comment = ci[ci.rindex("\n\n", 0, start) + 2:start]
    assert "on main only" not in comment, (
        "the fuzz job's leading comment still says main only; it runs on every Gitea push and PR"
    )
    for command in (
        "run: just fuzz-session 200 40",
        "run: just action-matrix",
        "run: just fuzz-geometry 1500 4",
    ):
        assert command in body, f"the fuzz job no longer runs `{command}` as its own step"


def test_env_example_is_gone() -> None:
    # Every variable it held configured the deleted Flask/Postgres stack, and a
    # browser-only app reads no environment at runtime at all.
    assert not (ROOT / ".env.example").exists()


def test_frontend_package_json_declares_node_floor() -> None:
    # AR-L1: pin the Node floor Vite 8 actually requires.
    pkg = json.loads(_read("app/package.json"))
    assert pkg.get("engines", {}).get("node") == ">=22.12.0"


def test_runtime_config_file_is_gone() -> None:
    """The per-deployment backend flag file must not come back.

    It existed to tell one app bundle whether a Flask backend was in front of
    it. With the server gone there is one build and one behaviour, so a
    runtime-config.js reappearing would mean a deployment fork reappeared with
    it -- and the file is loaded by a blocking script tag in index.html, so it
    would be doing that invisibly, before any test-covered code runs.
    """
    assert not (ROOT / "app/public/runtime-config.js").exists()
    assert not (ROOT / "app/scripts/writeRuntimeConfig.mjs").exists()
    assert "runtime-config" not in _read("app/index.html")


def test_setup_doc_states_node_floor() -> None:
    # AR-N (stale floor): Node.js >= 18 no longer builds with Vite 8.
    text = _read("docs/setup.md")
    assert "Node.js >= 22.12" in text


def test_setup_doc_quotes_the_mypy_recipe() -> None:
    # AR-N: the canonical type-check is `just mypy`. A quoted bare command
    # drifted once already (it missed app/scripts/cadqueryReference.py),
    # so the doc points at the recipe and the target list lives in the justfile.
    text = _read("docs/setup.md")
    assert "just mypy" in text
    assert "just python" in text
    assert "mypy tests/ oversolved/" not in text


def test_select_doc_names_the_extreme_near_parallel_trap() -> None:
    """F2 from the spatula practice run: `extreme` may pick a neighbour face.

    The selector pool can hold a parallel face of another feature a fraction
    further along the axis, and nothing in the reply marks its owner. The doc
    has to send the author to created_by / on_face before that surprise lands
    a sketch on the wrong face.
    """
    doc = _squashed(_read("docs/drive.md"))
    assert "A parallel face of another feature that sits a fraction further along the axis wins" in doc
    assert "`created_by`" in doc and "`on_face`" in doc


def test_lint_py_docstring_points_at_real_convention_doc() -> None:
    # Tooling drift: lint.py described its rules as living in CLAUDE.md, which
    # does not exist; they live in AGENTS.md.
    text = _read("lint.py")
    assert "CLAUDE.md" not in text
    assert "AGENTS.md" in text


def test_fuzz_geometry_recipe_requires_a_real_kernel() -> None:
    """An unprovisioned tree must fail `just fuzz-geometry`, not skip it.

    Every robustness suite is skipIf(!occAvailable); the recipe therefore has
    to ask for the real kernel explicitly, or the main gate can report a green
    geometry sweep that never built anything.
    """
    justfile = _read("justfile")
    start = justfile.index("fuzz-geometry seeds=")
    body = justfile[start:].split("\n\n", 1)[0]
    assert "FUZZ_REQUIRE_REAL=1" in body, "the fuzz-geometry recipe no longer requires the real kernel"
    assert "KERNEL_PROVISIONED=1" in body, "the fuzz-geometry recipe no longer arms the provisioning guards"


def test_ci_fuzz_job_requires_a_real_kernel() -> None:
    ci = _read(".github/workflows/ci-gitea.yaml")
    start = ci.index("  fuzz:")
    body = ci[start:].split("\n  #", 1)[0]
    assert 'KERNEL_PROVISIONED: "1"' in body
    assert 'FUZZ_REQUIRE_REAL: "1"' in body


def test_ci_arm_build_raises_the_node_heap() -> None:
    """The 4 GB arm runner needs a V8 cap above Node's ~2 GB default for a cold
    tsc -b; the x86 legs keep the default."""
    ci = _read(".github/workflows/ci-gitea.yaml")
    start = ci.index("      - name: npm build\n")
    step = ci[start:].split("\n      - ", 1)[0]
    assert "matrix.light" in step, "the raised heap is no longer limited to the arm leg"
    assert "--max-old-space-size=3072" in step, "the arm leg lost its V8 heap cap"


def test_ci_never_regenerates_icons_in_place() -> None:
    """CI compares the committed SVGs; regenerating them first compares them to
    themselves. `just icons` stays the one deliberate writer."""
    required = (".github/workflows/ci-gitea.yaml", ".github/workflows/ci-github.yaml")
    for rel in (*required, ".github/workflows/pages-github.yaml"):
        text = _read(rel)
        for line in text.splitlines():
            if "oversolved/icons.py" in line:
                assert "--check" in line, f"{rel} regenerates the icon SVGs in place: {line.strip()}"
    # Every workflow that installs Python runs the check; a dropped step must
    # fail here rather than leaving no line to inspect.
    for rel in required:
        assert "oversolved/icons.py --check" in _read(rel), (
            f"{rel} no longer checks the committed icons"
        )


def test_frontend_lint_scans_the_root_configs() -> None:
    """The root configs sit beside src/ and scripts/, so the folders alone miss
    them; the recipe and CI name them explicitly."""
    justfile = _read("justfile")
    start = justfile.index("app-lint:")
    body = justfile[start:].split("\n\n", 1)[0]
    for name in ("eslint.config.js", "resolve-alias.loader.mjs", "vite.config.ts", "vitest.config.ts"):
        assert name in body, f"app-lint no longer lints {name}"
    for rel in (".github/workflows/ci-gitea.yaml", ".github/workflows/ci-github.yaml"):
        assert "app/eslint.config.js" in _read(rel), f"{rel} no longer lints the frontend root configs"


def test_testing_doc_action_matrix_counts_match_the_baseline() -> None:
    """Hand-written counts are what drifted; derive them from the baseline."""
    baseline = _action_matrix()
    sweep = baseline["sweep"]
    phrase = (
        f"{sweep['docs']} documents x up to {sweep['maxTargetsPerDoc']} targets "
        f"x {sweep['commands']} commands, {len(baseline['rows']):,} rows"
    )
    assert phrase in _squashed(_read("docs/testing.md")), (
        f"docs/testing.md no longer states the live matrix sweep ({phrase}); "
        "regenerate the baseline and update the prose together"
    )


def test_testing_doc_part_spec_count_matches_the_matrix() -> None:
    commands = _action_matrix()["sweep"]["commands"]
    phrase = f"(the sketch/part editor, {commands} specs)"
    assert phrase in _squashed(_read("docs/command_system.md")), (
        f"docs/command_system.md no longer states `{phrase}`; the sweep enumerates PART_COMMAND_SPECS"
    )


def test_testing_doc_session_fuzz_count_matches_the_registry() -> None:
    count = _mutation_example_count()
    phrase = f"over the {count}-type mutation example registry"
    assert phrase in _squashed(_read("docs/testing.md")), (
        f"docs/testing.md no longer states `{phrase}`; update it with MUTATION_EXAMPLES"
    )


def test_testing_doc_ci_fuzz_size_and_gate_match_the_workflow() -> None:
    ci = _read(".github/workflows/ci-gitea.yaml")
    start = ci.index("  fuzz:")
    body = ci[start:].split("\n  #", 1)[0]
    assert "if: github.server_url != 'https://github.com'" in body
    assert "refs/heads/" not in body, "the fuzz job is no longer ungated across branches"
    assert "run: just fuzz-session 200 40" in body
    assert "run: just fuzz-geometry 1500 4" in body
    doc = _squashed(_read("docs/testing.md"))
    assert "on every Gitea push and PR" in doc, "docs/testing.md lost the fuzz job's CI gate"
    assert "just fuzz-session 200 40" in doc, "docs/testing.md no longer states the main-gate session size"
    assert "just fuzz-geometry 1500 4" in doc, "docs/testing.md no longer states the main-gate geometry size"


def test_testing_doc_node_matrix_matches_ci() -> None:
    for rel in (".github/workflows/ci-gitea.yaml", ".github/workflows/ci-github.yaml"):
        ci = _read(rel)
        matrix = re.search(r"node-version: \[([^\]]+)\]", ci)
        assert matrix is not None, f"{rel} lost its Node matrix"
        versions = [part.strip() for part in matrix.group(1).split(",")]
        assert versions == ["22", "24", "26"], f"the Node matrix in {rel} moved to {versions}"
    doc = _squashed(_read("docs/testing.md"))
    assert "the matrix runs 22, 24 and 26" in doc, (
        "docs/testing.md no longer states the CI Node matrix; it must not claim a leg below 22.6"
    )
    assert "no CI leg is that old" in doc


def test_testing_doc_regressions_replay_matches_the_suite() -> None:
    suite = _read("app/src/testing/robustnessFuzz/regressionsReal.test.ts")
    assert re.search(r"endsWith\(\s*['\"]-minimal\.json['\"]\s*\)", suite), (
        "the fixture replay suite stopped reading *-minimal.json"
    )
    doc = _squashed(_read("docs/testing.md"))
    assert "nothing replays the directory yet" not in doc, (
        "regressionsReal.test.ts replays every *-minimal.json fixture on the PR gate"
    )
    assert "regressionsReal.test.ts" in doc and "replays every `*-minimal.json`" in doc


def test_every_production_build_runs_dist_scan() -> None:
    """Every published or packaged production dist is scanned for the dev-only bridge."""
    workflows = sorted((ROOT / ".github" / "workflows").glob("*.yaml"))
    scanned = []
    for path in workflows:
        text = path.read_text()
        build_starts = [match.start() for match in re.finditer(r"^\s*run:\s+npm run build\b.*$", text, re.M)]
        if not build_starts:
            continue
        scan_starts = [
            match.start()
            for match in re.finditer(r"^\s*run:\s+node scripts/distScan\.mjs\s*$", text, re.M)
        ]
        rel = str(path.relative_to(ROOT))
        assert scan_starts, f"{rel} builds a production dist without a dist-scan step"
        assert len(scan_starts) >= len(build_starts), (
            f"{rel} has {len(build_starts)} production build steps but only {len(scan_starts)} dist-scan steps"
        )
        for build_start in build_starts:
            assert any(scan_start > build_start for scan_start in scan_starts), (
                f"{rel} runs a production build with no dist-scan after it"
            )
        for scan_start in scan_starts:
            block = text[scan_start:scan_start + 120]
            assert "working-directory: app" in block, f"{rel} dist-scan does not run from app/"
        scanned.append(rel)
    assert scanned, "no workflow runs a production app build; the guard would pass vacuously"

    justfile = _read("justfile")
    header = re.search(r"^app:\s*$", justfile, re.M)
    assert header is not None, "the justfile lost its `app` recipe"
    body = justfile[header.start():].split("\n\n", 1)[0]
    assert "just build" in body and "just dist-scan" in body, "`just app` lost build or dist-scan"
    assert body.index("just build") < body.index("just dist-scan"), (
        "`just app` runs dist-scan before the build it scans"
    )


def test_kb_counts_match_the_live_files() -> None:
    """The knowledge base lives in the separate feature/ repo; skip without it."""
    path = ROOT / "feature" / "knowledgebase.agent.md"
    if not path.is_file():
        pytest.skip("feature/knowledgebase.agent.md is absent (feature/ is a separate, gitignored repo)")
    text = _squashed(path.read_text())
    count = _mutation_example_count()
    assert f"the {count}-type mutation example registry" in text, (
        f"the knowledge base no longer states the live MUTATION_EXAMPLES count ({count})"
    )
    cases = _oracle_case_count()
    assert f"({cases} recipe parts" in text, (
        f"the knowledge base no longer states the live oracle case count ({cases})"
    )
    assert "on every Gitea push and PR" in text, (
        "the knowledge base lost the fuzz job's CI gate"
    )
