"""Guards for the GitHub-only desktop installer workflow.

The desktop build must stay main-only, GitHub-only, unsigned, and artifact-only:
a second workflow that publishes a release, pulls in another architecture, or
skips the checks before packaging would break that contract silently.
"""

import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent.parent
WORKFLOW = ROOT / ".github" / "workflows" / "desktop-github.yaml"


def _read() -> str:
    return WORKFLOW.read_text()


def _job_block(name: str) -> str:
    text = _read()
    start = text.index(f"  {name}:\n")
    next_job = re.search(r"^  [a-z][a-z0-9-]*:\s*$", text[start + len(name) + 4:], re.M)
    end = start + len(name) + 4 + next_job.start() if next_job else len(text)
    return text[start:end]


def test_workflow_triggers_on_main_push_and_dispatch() -> None:
    text = _read()
    assert "push:\n    branches: [main]" in text
    assert "workflow_dispatch:" in text
    assert "pull_request" not in text
    branches = re.findall(r"branches:\s*\[([^\]]+)\]", text)
    assert branches == ["main"], f"desktop triggers moved away from main only: {branches}"


def test_every_job_is_github_only_and_main_only() -> None:
    text = _read()
    jobs_section = text.split("\njobs:\n", 1)[1]
    jobs = re.findall(r"^  ([a-z][a-z0-9-]*):\s*$", jobs_section, re.M)
    # Only the two declared jobs may exist; an extra ungated job would be a
    # second entry point into packaging or artifact upload.
    assert jobs == ["check", "desktop"], f"unexpected job list: {jobs}"
    for name in ("check", "desktop"):
        block = _job_block(name)
        assert "github.server_url == 'https://github.com'" in block, f"{name} is not GitHub-gated"
        assert "github.ref == 'refs/heads/main'" in block, f"{name} is not main-gated"
        assert "permissions:\n      contents: read" in block, f"{name} has no read-only permission"


def test_matrix_is_only_ubuntu_and_windows_x64() -> None:
    desktop = _job_block("desktop")
    assert "os: [ubuntu-latest, windows-latest]" in desktop
    lower = _read().lower()
    for forbidden in ("macos", "arm64", "windows-11-arm", "ubuntu-24.04-arm", "darwin"):
        assert forbidden not in lower, f"desktop workflow names a forbidden platform: {forbidden}"


def test_required_steps_and_commands_are_present() -> None:
    text = _read()
    assert "deploy" in text.lower(), "the third-party notice workflow scan expects the deploy word"
    for command in (
        "occ:install",
        "occ:provision",
        "licenses:check",
        "dist-scan",
        "desktop:verify",
        "desktop:verify-electron",
        "desktop:unpack-check",
        "desktop:smoke",
        "--target web",
        "fetchOccSource.mjs app/dist/third_party/opencascade/source",
        "npx vitest run",
        "sha256sum",
        "Get-FileHash",
        "xvfb-run -a npm run desktop:smoke",
    ):
        assert command in text, f"desktop workflow lost {command}"


def test_desktop_job_builds_only_the_web_target_and_never_publishes() -> None:
    desktop = _job_block("desktop")
    assert "--target web" in desktop
    assert "--target nodejs" not in desktop
    assert "--features fuzz" not in desktop
    assert "publish" not in desktop.replace("--publish never", "")
    stripped = _read().replace("--publish never", "")
    assert "publish" not in stripped.lower(), "the workflow publishes something besides a never-publish build"
    for release_word in ("gh release", "action-gh-release", "upload-release", "create-release"):
        assert release_word not in desktop.lower(), f"desktop workflow creates a release: {release_word}"


def test_all_actions_are_sha_pinned_and_credentials_are_not_persisted() -> None:
    text = _read()
    uses = re.findall(r"uses:\s*(\S+)", text)
    assert uses, "desktop workflow has no action references"
    for ref in uses:
        assert re.fullmatch(r"[^@]+@[0-9a-f]{40}", ref), f"action is not pinned to a 40-hex SHA: {ref}"
    assert "persist-credentials: false" in text
    assert text.count("persist-credentials: false") >= 2
    assert "toolchain: 1.101.0" in text
    assert "wasm-pack@0.15.0" in text
    assert "FORCE_JAVASCRIPT_ACTIONS_TO_NODE24" in text


def test_concurrency_is_declared_once_on_the_desktop_job() -> None:
    text = _read()
    assert not re.search(r"^concurrency:\s*$", text, re.M), "top-level concurrency duplicates the job block"
    blocks = re.findall(r"^    concurrency:\s*$", text, re.M)
    assert len(blocks) == 1, f"expected one job-level concurrency block, found {len(blocks)}"
    desktop = _job_block("desktop")
    assert (
        "    concurrency:\n"
        "      group: ${{ github.workflow }}-${{ github.ref }}\n"
        "      cancel-in-progress: false\n"
    ) in desktop
    check = _job_block("check")
    assert "concurrency:" not in check
    assert text.count("cancel-in-progress: false") == 1
    assert text.count("group: ${{ github.workflow }}-${{ github.ref }}") == 1


def test_check_job_runs_the_web_gate_with_node_24() -> None:
    check = _job_block("check")
    assert "python-version: \"3.13\"" in check
    assert "node-version: \"24\"" in check
    assert "npm ci" in check
    assert "npm run lint" in check
    assert "app/electron" in check
    assert "npm run build" in check
    assert "node scripts/distScan.mjs" in check
    assert "npx vitest run" in check
    assert "npm run licenses:check" in check
    assert "flake8" in check
    assert "pytest tests" in check


def test_desktop_job_needs_check_and_uploads_sha_named_artifacts() -> None:
    desktop = _job_block("desktop")
    assert "needs: [check]" in desktop
    assert "fail-fast: false" in desktop
    assert "name: oversolved-desktop-${{ matrix.os }}-${{ github.sha }}" in desktop
    assert "if-no-files-found: error" in desktop
    assert "app/release/SHA256SUMS" in desktop
    assert "retention-days: 90" in desktop
    assert "app/release/*.exe" in desktop
    assert "app/release/*.AppImage" in desktop
    assert "app/release/*.deb" in desktop
    smoke = desktop.index("desktop:smoke")
    assert "runner.os == 'Linux'" in desktop[max(0, smoke - 160):smoke], "smoke is not Linux-only"


def test_workflow_does_not_call_just() -> None:
    assert not re.search(r"^\s*run:\s*just\b", _read(), re.M)
