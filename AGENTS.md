# Project: Oversolved

A mechanical CAD system running entirely in the browser. React frontend,
OpenCascade + the Rust solvers compiled to WASM in Web Workers, documents
persisted to IndexedDB; a folder or zip is only imported or exported.
There is no server and no database process.

## Structure
- `app/` - React app, the whole product (must `cd app` before running app commands)
- `sketch-solver/`, `geom-core/`, `mate-solver/`, `solver-core/`, `sheet-core/`, `export-2d/`, `doc-core/`, `drawing-core/`, `part-core/`, `doc-wasm/` - Rust workspace (solvers and the document engine), built to WASM
- `oversolved/` - dev tooling only: build-time icon generation (`icons/` package, `icon_cairo.py`; `icons.py` is the launcher) and the webview MCP server (`webview.py` and its supervisor `webview_server.py`, see "Webview")
- `tests/` - pytest suite for the Python tooling and the docs/config invariants
- `lint.py` - the project's own comment-style and file-hygiene linter
- `external/oversolved-occt` - gitignored checkout of the OCCT build repo (see "OCCT build repo")

## Python Commands
from the justfile: `just python`

No Python runs at app runtime: the recipe gates the icon generator, `lint.py`,
and the tooling tests. It was called `backend` until the backend was deleted;
the old name outlived its subject and was retired with it.

Every gate tees its full output to a log in `tmp/` as well as printing to
stdout, and keeps the gate's own exit code (pipefail). One run is slow, so the
log lets you re-grep the result afterwards without re-running the gate.

```bash
just python    # every Python gate, aggregate log in tmp/just_python.log
just mypy      # type-check the tooling; the target list lives in the recipe
just ruff      # lint the tooling (CI still runs flake8 as the safety net)
just lint-py   # comment style and file hygiene over oversolved, tests and app/scripts
just pytest    # the tooling and docs/config tests
```

## App Commands
from the justfile: `just app`

`just app` chains eight recipes: `icons-check` (fail on a stale SVG
against `oversolved/icons.py`), `python` (the whole Python gate, because its
docs/config tests break on changes that touch no `.py` file), `app-lint` (`npm run lint` plus `lint.py
src scripts`), `typecheck` (`npx tsc -b`), `vitest` (`npx vitest run`),
`licenses` (verify the checked-in notice bundles are current), `build`
(`npm run build`), and `dist-scan` (scan the production build for the dev-only
drive bridge). Run from the project root; the aggregate tees to
`tmp/just_app.log` and each gate to its own `tmp/` log.

```bash
just dev            # Vite dev server on 5173
just mcpbridge      # live MCP bridge for a browser tab (prints the connection string)
just icons          # regenerate app/src/assets/icons from oversolved/icons.py
just icons-check    # fail if a committed SVG differs from its generator (writes nothing)
just app-lint  # npm run lint + .venv/bin/python lint.py src scripts
just typecheck      # tsc -b over every referenced tsconfig
just vitest         # npx vitest run
just licenses       # npm run licenses:check
just build          # npm run build
just dist-scan      # scan app/dist for the dev-only drive bridge
```

The live MCP bridge server is started by hand with `just mcpbridge` and never
by an agent; the human pastes the printed connection string into the browser
tab. It listens on loopback only and its token is consent for that tab.

The desktop build is an Electron shell over the same `app/dist` served from
`app://oversolved/`, under `app/electron/` with no renderer fork, preload or
IPC. `just desktop` mirrors the GitHub-only `.github/workflows/desktop-github.yaml`
(Windows x64 and Linux x64 unsigned installers as artifacts, main only);
installers are not shipped from here.

## Rust Commands
from the justfile: `just rust`

`just rust` chains `rust-fmt` (`cargo fmt --all --check`), `rust-lint` (clippy
with `-D warnings` plus `lint.py` on the crates) and `rust-test` (`cargo test
--workspace`), the same three CI runs. Any Rust change must pass it, and must
rebuild the WASM with `just wasm` before `just app`.

```bash
just rust-fmt   # cargo fmt --all --check (run `cargo fmt --all` to fix)
just rust-lint  # clippy -D warnings + lint.py over every crate
just rust-test  # cargo test --workspace, including the in-gate sketch fuzz
just doc-types  # regenerate the generated document types and JSON Schema
```

## Fuzz Suite
from the justfile: `just fuzz`

`just fuzz` is the top-level entry point for the main-gate suite: `fuzz-session`
(seeded mutation and undo/redo sequences, 200 x 40), `action-matrix` (the full
command sweep against its baseline), then `fuzz-geometry` (seeded feature chains,
1500 seeds). It runs on every Gitea push and PR and takes about 17 minutes; the
CI job calls the three recipes as separate steps so each suite has its own status
and duration, while the aggregate tees to `tmp/just_fuzz.log` and each recipe to
its own log.

A fuzz is a seeded generator plus invariant checks. A ratchet is a committed
baseline that fails when it moves: the action matrix, the volume oracle, and the
pinned seeds of every fuzz. The other fuzzes are outside the long suite: the
document loader fuzz and the volume oracle run in `just vitest`, and the
sketch area-builder fuzz runs in `just rust-test` (`just fuzz-sketch <from> <to>`
harvests wider ranges).

```bash
just fuzz                    # the full main-gate suite
just fuzz-session 500 60     # bigger session sweep
just fuzz-geometry 5000 4    # dedicated full-scale geometry sweep
just action-matrix           # the matrix alone
just fuzz-sketch 0 300       # harvest a sketch range (writes fixtures)
```

## Machine budget

One optional, gitignored `.env` at the repo root sets how many cores one gate
run may use on that machine:

```bash
OVERSOLVED_CPUS=4
```

`just` loads it itself (`set dotenv-load`, so a worktree finds the main tree's
file by walking up) and `app/scripts/forkBudget.mjs` walks up to it for a
direct `npx vitest` call, so both read the same file. It is a per-run budget,
not the machine total: an orchestrator that runs N implementers at once picks N
so that N x `OVERSOLVED_CPUS` stays within the machine's cores.

Precedence, most specific first: a tool's own variable (`VITEST_MAX_FORKS`,
`FUZZ_SHARDS`, `ACTION_MATRIX_SHARDS`, `CARGO_BUILD_JOBS`, `BINARYEN_CORES`,
`RUST_TEST_THREADS`, `ROBUSTNESS_FUZZ_WORKERS`), then `OVERSOLVED_CPUS` from
the environment, then from `.env`, then the gate's own default. A recipe's
width argument asks for a width; the budget lowers it when it is smaller, so
the budget is a ceiling and never raises a width. Vitest has no width argument
of its own, and the two sharded sweeps size themselves the same way: a set
budget is the count directly, and half the host's CPU count is only the default
when no budget is set, capped at the shard files on disk. A tool variable still
overrides either. A value that is not a positive integer is ignored with one
warning line, never a failed gate. Write it as a bare integer: the `.env`
reader used for a direct `npx vitest` does not strip quotes. The file is
gitignored (`*.env`) and is never committed.

The same `.env` can set `OVERSOLVED_DEV_HMR=0`: `app/vite.config.ts` then
serves with `server.hmr: false`, so a long agent run picks up code only on a
deliberate reload instead of hot-swapping under an open editor.

The same `.env` can set `OVERSOLVED_MAX_LOAD=12`: gates then wait until the
1-minute load average drops below that threshold before starting. The gate
polls every 10 seconds and shows progress. Set `OVERSOLVED_MAX_LOAD_WAIT=600`
to control the maximum wait time in seconds (unset or 0 means wait indefinitely).
If the timeout is reached, the gate refuses. When `OVERSOLVED_MAX_LOAD` is unset,
the load check always passes (infinite threshold). The check runs before
`check`, `python`, `rust`, `app`, and `fuzz` recipes. A malformed threshold
value warns and allows (same policy as `OVERSOLVED_CPUS`).

## OCCT build repo
OCCT is built in `ftobler/oversolved-occt` and consumed here only as a pinned
release (`app/occ.pin.json`). Its one checkout is `external/oversolved-occt`
in the main tree (gitignored, its own git and its own `AGENTS.md`); worktrees
share it, branched there per change. Each release ships `bound.json` (what it
binds), and `app/src/__tests__/occUsage.test.ts` (in `just vitest`)
fails by name when the kernel uses a class the pinned release does not bind.

```bash
just occt-repo                    # clone it, or fetch its tags
just occt bindings link smoke     # run its recipes from any tree's root
just occt-diff                    # used-not-bound and listed-not-released
```

A capability bump (a class the kernel needs) is a branch there plus a repin
here; agents stop before its merge and tag, which are the user's. The steps
are in `feature/knowledgebase.agent.md`, "OCC artifact delivery".

## Webview
The `webview` MCP server (`oversolved/webview.py`, registered in `.mcp.json`)
drives a headless Chromium against the running dev server: `open_page` (with an
optional selector to wait for), `reload`, `back`, `current_url`, `page_text`,
`controls` (role and accessible name per control, e.g. `- button "Line"`, which
is itself the selector `role=button[name="Line"]`; `title` is tip text only),
`screenshot` (whole page, one element, or a `clip` region), `click`,
`console_log`, and for CSS debugging `inspect` (computed styles, box, and what
covers it), `hover`, `type_text`, `press_key`, `scroll` and `set_viewport` (a
`scale` above 1 renders readable pixels). `click_at`, `drag` and `move` press
the page by coordinate, the only way onto a canvas, and `scene` is how a canvas
target is found first: it names a 3D target (or takes a page point or a model
point), reports where to press and what a click there would resolve, and with
`click=True` presses it and says whether the selection took it. `choose_files`
hands project files to a file input or to the picker a click opens, and
`drop_files` drops them as a desktop file drag does (a mouse `drag` never
becomes a file drop); both take only files inside the project. `reset` deletes
the browser and relaunches one that has never seen this page. Use it to look at
a UI change in the real app, not as a substitute for tests.

The host runs `webview.py`, whose `webview_server.py` supervisor owns the MCP
stdio connection and spawns the engine again with `OVERSOLVED_WEBVIEW_ENGINE=1`
as a child process in its own process group; the engine owns Playwright, the
browser and the tab. Every proxied tool call has a hard 60 second deadline. On
deadline, or when the CPU watchdog sees the engine group use more than 90% of
one core for 20 consecutive seconds, the supervisor SIGKILLs the engine group
and clears the browser and tab, and every in-flight call on that engine fails
with the same reason; the next tool call starts a fresh engine. Engine startup
and the initial `tools/list` fetch have a 10 second deadline: `tools/list` still
answers with `restart_server` plus the last cached engine tools (or just
`restart_server` before any cache), and retries on a later call. The tool list
always adds `restart_server`, which kills the current engine and answers
immediately even while another call is hung or the engine is burning CPU; use
it to restart the server from inside the session. A restart clears the browser,
profile, tab, console log, viewport and capture scale because all of that lives
in the engine process. Editing `webview.py` is picked up by the next engine;
editing `webview_server.py` still needs a host reconnect. The CPU threshold and
window are overridden with `OVERSOLVED_WEBVIEW_CPU_LIMIT` and
`OVERSOLVED_WEBVIEW_CPU_WINDOW_S` (the call, startup and sample timings with
`OVERSOLVED_WEBVIEW_CALL_TIMEOUT_S`, `OVERSOLVED_WEBVIEW_START_TIMEOUT_S` and
`OVERSOLVED_WEBVIEW_CPU_SAMPLE_S`).

- Find and aim through the bridge, act only through real input. `scene` reads
  `window.__oversolved` (a dev build, part editor pages only) with its read-only
  methods (`inspect`, `idle`, `handles`, `pickAt`, `worldToScreen`); the
  bridge's execute, script, mutation and repro paths are unreachable from the
  webview, so a pick that misses, a hover that fights a click or a dead button
  is still a bug an agent can find. The recipe is locate, check `picks`, click,
  read `after`.
- `[vite] hot updated` lines in `console_log` mean the dev server swapped code
  under the page; a crash right after one is retried after a page `reload`
  before it is reported as a bug.
- Constraint tiles appear 500 ms after the pointer rests on their geometry and
  are clicked by name or handle; a resting pointer keeps them up.

- Agents never start the dev server. The user runs `just dev`; if it is not
  up, ask for it instead of launching it.
- The server's tests never need the dev server. `tests/test_webview.py` and
  `tests/test_webview_server.py` answer every call with fake tabs or engines
  and refuse to start Playwright, so no pytest may depend on `just dev` being
  up. Only a hand-written probe script in `tmp/` talks to the running app.
- Ask the user before using the webview, unless they granted it for the task
  at hand. Permission covers that task only, not later ones.
- Local machine only. `open_page` declines any host outside `_ALLOWED_HOSTS`
  in `webview.py` (localhost). That fence exists because the webview once
  switched a real lamp on a LAN device. Agents never widen it, edit it, or
  route around it (another browser, a probe script, a redirect); a refusal
  goes back to the user as a question.
- One-time machine setup, in order: the Python packages (`mcp`, `playwright`)
  come with the dev extra, `.venv/bin/python -m pip install -e ".[dev]"`
  (a venv older than that extra needs it rerun); then the browser,
  `.venv/bin/playwright install chromium`; then its system libraries,
  `sudo .venv/bin/playwright install-deps chromium` (the user's step; it
  needs root). Without the libraries every call fails, and the error names
  the missing one.

## Branch flow
- `dev` takes every change, merged often. Gitea runs the long suite on every push and PR, so no snapshot branch is needed to reach it; a green `dev` is later merged to `main`. Agents never merge or push to `fuzz` or `main`.
- A red fuzz report belongs to the commit CI checked out, which `dev` may have moved past: reproduce at that commit (a detached worktree), bisect if the cause is not obvious, and land the fix on `dev`.
- An unfired pin is a finding, not a table edit: find out why it stopped firing before deleting it. It may be a regression that now stops the chain earlier.

## Conventions
- The frontend goal is: If I delete the Viewport, the logic should still pass unit tests.
- `code_guideline.md` should help navigate the codebase.
- Test driven development. App changes must pass `just app`. Python tooling changes must pass `just python`. Rust changes must pass `just rust`.
- Gates tee a full copy of their output to `tmp/<gate>.log` while also printing to stdout.
- For each feature try to make a test.
- All CAD computation (solver + OpenCascade) runs in WASM inside Web Workers in the browser. Documents are stored in IndexedDB, the only permanent store; a folder or zip is only an import source or export destination. Nothing is sent to a server; there is no server.
- mypy and ruff run on both `oversolved/` and `tests/`; CI additionally runs flake8 as the safety net
- code style: do not use em or en-dashes.
- Agents must not commit to git unless prompted directly by the user.
- Use two spaces before inline comments. Example: `be_nice = True  # sometimes`
- Do not use banner comments or ASCII-art dividers (e.g. `====...`, `----...`). Keep any separators minimal. The approved divider is one line `# ─── {text} ───`.
- Comments must describe intent, not restate the code. They are part of the project code style and always wanted when they carry knowledge or intent the writer had. Agent default "no comment" rules do not apply here.
- Try to keep files shorter than 1k lines. This is not a hard limit.
- icons are defined in the `oversolved/icons/` package (family modules such as `toolbar.py`); `icons.py` is only the launcher.
- To look at an icon change: `just icons`, then open `/docs/icons?q=<name>` in the webview (see "Webview" for when it may be used). Each card shows the icon as the app draws it, raw, and zoomed on the 24-unit grid; screenshot one with the selector `[data-icon="<name>"]`.
- MCP servers are defined once in `.mcp.json` (Claude Code's format); OpenCode reads `mcp.servers` in `.opencode/opencode.json`, which `just mcp-config` provisions from it (`oversolved/mcp_config.py`, also with a `--check` mode); the pytest suite fails drift.
- CAD solver/core is 'blind and deaf'. It communicates via structured-clone postMessage from Web Workers to the main thread.
- Every change to the document is a `Mutation` applied through its editor's doc hook (`usePartDoc`, `useAssemblyUndoRedo`), the only path undo/redo records; commands are the named user actions that may produce one, and state not stored in the document (selection, hover, active tool, keybindings) is exempt.
- Sketches in examples, catalog scripts and practice runs are fully constrained; a feature-specific test whose subject is not the sketch may keep a free fixture profile and filter only its underconstrained warning. An underconstrained sketch is a build warning, never a failed export.
- The one doc write outside that path is the solver write-back (`useSolver`'s `applySolveResult`). It bakes solved geometry, installs the kind a projected entity resolved to, reconciles a face projection's derived member id map, stores each sketch's `edit_frame` when that sketch's edit is open (or seeds an absent one), and reconciles `part_style` from the solve, which is derived from the authored spec, not user intent, so it records no undo entry; undo re-solves to re-derive it. It makes one authored change: a full solve removes a projection that never had geometry and whose source feature is no longer in the document (`emptyProjections.ts`), with a journal entry so a replay repeats it and still no undo entry, and it tells the user by name; one that ever had geometry stays and is painted red, and one whose source feature exists but was not built, or is unclear, stays with its warning. Do not route new user edits through it.
- Commit style, start the comment as a normal sentence. E.g don't do `fix(solver): split the...` but do: `Fix split in solver...`. Keep it short: a few lines, not a large paragraph.

## Feature planning / implementing

When asked to plan a feature:
- Place the plan in `feature/<topic>.md` (this folder has its own git repo and is gitignored from the main project)
- Read the codebase and do deep architectural research before writing
- Write a detailed plan including test specs
- Do NOT execute the plan or touch any other files
- Read existing `feature/*.md` files first to know what is already in development
- A plan built from MCP practice findings cites the run directory as evidence and never lists deleting it as an action (see the implement rules below).
- Keep an overview and order of execution of features to apply documented in `feature/overview.md`. Keep it very short. One line per feature.
- A plan that needs OCCT classes the pinned release does not bind (`just occt-diff`, or `bound.json` in the release) lists them in a section `## ─── OCCT capability ───`, and its build repo work is its own `oversolved-occt-<topic>` overview entry ahead of the feature.

When asked to implement a feature:
- Consult `feature/overview.md` to find the next feature to implement in sequence.
- You read the `feature/<topic>.md` and execute according to content.
- Always make tests. Especially on bugs.
- Code review using a subagent.
- When done append a one-line shipped entry to `feature/overview.md` and remove the `*.md` file you implemented the feature from.
- MCP practice output is permanent: never delete `bugreports/mcp-practice/<slug>/` run directories or `scratch/mcp-practice/scripts/`, even when a plan's findings came from them. The plan file is what gets deleted. A plan that says otherwise is stale; skip that step.
- Use a worktree in `.worktrees/<topic>` with branch `feature/<topic>` except if the user indicates you directly to work in `dev` or any other branch.
- The main tree is the dev server's live source: an implementer edits only inside its worktree, and a subagent's prompt names the worktree path and forbids writing outside it. Writing into the main tree hot-swaps the running app under the user's cursor.

When the user asks to plan a feature but mentions of making it light or quick:
- Do not do research.
- dump his intent + your immediate knowledge (if you have any) inside the feature plan
- Do not play the architect, that is here the implementers job.
- Can be as simple as a mental note or a TODO item.

## feature/overview.md

An kanban board or a index, not a history. Its job is to be scannable in seconds. Rules:

- One line per entry, always. No continuation lines, no paragraph prose.
- Every entry starts with its state: `pending`, `in_flight`, `merging`, `shipped`, or `deferred`. In special circumstances states as `review`, `blocked` are allowed but should be avoided.
- Findings, rationale and detail live in the plan, the review file, or git, never here. A plan file is deleted once shipped, so the one-liner is all that remains.
- Pending: `- [pending] topic (feature/<topic>.md): one-line intent.`
- In Flight: `- [in_flight] topic (feature/<topic>.md): one-line intent.` Some agent is working on this. Agents are ephemeral and have no name to track. Whoever creates the worktree must update this.
- Merging: `- [merging] feature/<topic> topic (feature/<topic>.md): one-line outcome.` Only when the user asks for the implementation but explicitly not the merge to `dev`. The implementation is done and committed on its feature branch, which is pushed to `origin` (`git push -u origin feature/<topic>`); the entry names that branch where a shipped entry names its hash. The branch is not merged to `dev` and the plan file stays until it is. Whoever merges it later turns the entry into `shipped` with the merge hash and does the shipped cleanup.
- Shipped: `- [shipped] <hash> topic (~~feature/<topic>.md~~): one-line outcome.` The hash is the main-repo tip commit, or the batch tip for a multi-commit entry. In this state the worktree is removed and the branch merged to `dev`. The cleanup is the responsibility of whoever merges it.
- Deferred: `- [deferred] topic (feature/<topic>.md): one-line note.`
- Agents auto-prune: on every touch, collapse the file back to one line per entry and move anything that needs a second sentence into the plan, the review file, or git.

## feature/flaky.md

A test that fails and then passes on an unchanged tree is flaky. Whoever meets
one, agent or subagent, reruns it (never weakens it), finishes the task, and
appends the line to `feature/flaky.md` itself, one line per test; the report it
hands back carries its answer as usual and names the flake. The file's own
header holds the line format. A test already listed gets its count bumped and its last-seen date
updated, never a second line. Fixing a flake is a plan like any bug; its line
goes when the fix ships.

## knowledge base

There is a knowledge base in `feature/knowledgebase.agent.md` and `feature/knowledgebase.user.md`.
The user file is to be kept original accurate. There are MY statements as the user. They are to be put there by the agent.
In the agent file the whole idea-knowledge-code flow comes together. Keep it detailed, put actual code references, codes and memory to remember in here.
`feature/knowledgebase.agent.md` is living reference only: current architecture facts, models, decisions, hard rules.
Shipped-feature post-mortems (root causes, traps, measurements) go to `feature/knowledgebase.history.md`, appended at the bottom, never edited afterwards.
Deferred work and accepted limitations go to `feature/backlog.md` (sections: needs a decision / accepted limitations / resolved); items needing a review-pass decision go under its "Needs a decision" (the separate `review-direction.md` was folded in on 2026-09-15).
- A change that makes a knowledge-base statement untrue updates that statement in the same batch; reviewers check this.
- `tests/test_knowledgebase_refs.py` guards the file references in `feature/knowledgebase.agent.md` and bans `file.ts:NNN` line refs; mark an intentional mention of deleted code with `(deleted)` right after the ref. A backtick-quoted ref claims the file is in the tree, so work still on an unmerged branch names its files in plain text with the branch named beside them (the knowledge-base header states this too). The check runs only where that separate subrepo is present, so it is verified locally and skips in CI.

## Temporary Directory

- if something needs temporary files do not use system wide `/tmp` but the project internal `tmp/`.
- do not access anything outside the project directory.

## Shell scope

- Every command's scope must be obvious at a glance. Pass the explicit
  working directory (the `workdir` parameter) instead of chaining
  `cd x && … ; cd .. && …`. A `cd ..` mid-command reads like leaving the
  project even when it does not, and has been rejected on sight before.
- This applies to the orchestrator and to every subagent alike: subagents
  must be told their worktree path up front and keep every call inside it.
- The shell resets to the repo root between calls; nothing needs a trailing
  `cd` back. Within one call, prefer two calls with explicit directories
  over one chained line.

## Shell commands under Claude Code

Applies to Claude Code only. Its Bash tool has no `workdir` parameter, and
`permissions.blockReadsOutsideWorkingDirectories` is on: before a command
runs, the harness must prove every path it touches lies inside the working
directories. Anything it cannot resolve statically stops for a human prompt,
which stalls unattended work. Each rule below comes from a logged rejection.

- No `cd` chained with other commands (`cd x && grep ... src/`, `cd ..`,
  `cd /abs/path; git diff`). After a `cd` every relative path is "computed
  at run time". Use absolute paths, `git -C <dir>`, `npm --prefix <dir>`,
  or a `cd /abs/path` alone as its own call (Claude Code keeps the cwd for
  the next call), then plain relative commands.
- Never write into the main tree while `just dev` serves it: the main tree is
  the live source, so edits go only to the worktree the prompt names.
- No shell variables in paths or loops over paths (`W=...; ln -s $R/x $W/x`,
  `for d in ...; do cp $d ...`, `$f`). Spell every path out literally, one
  command per path if needed.
- No `source` (`source .venv/bin/activate && just ...`). The recipes call
  `.venv/bin/python` themselves, so run `just <recipe>` plainly from the
  tree's root; call tools directly as `.venv/bin/python -m ...`.
- No subshells: `( ... )`, `$( ... )`, backticks. `(cmd | tail) && (cmd2 |
  tail)` becomes two calls, or `cmd 2>&1 | tail`.
- No code on stdin: `python3 - <<'EOF'`, `node -e`, heredoc scripts.
- No in-place or substituting stream editors: `sed -i`, `sed 's/...//'`,
  `perl -pi -e`. Edit files with the Edit tool (Write for new files). Only
  `sed -n 'A,Bp' file` reads pass; prefer the Read tool with offset/limit.
- Gate logs carry ANSI colour codes; do not strip them with `sed`. Use
  `grep -a` on the raw log or the Read tool on `tmp/<gate>.log`.
- No paths outside the project, including `../` escaping a worktree to reach
  the main tree's artifacts, and the harness task output files under
  `/tmp/claude-*`: a background command reports back on its own.
- `git` after a directory change, or after writing files git reads (HEAD,
  config, hooks), is unverifiable; run git as its own call with `git -C`.
- Keep a call to one purpose. A long `;`-chain fails as a whole if any part
  trips a rule, and the readable description no longer matches it.
- Worktree setup goes through `just worktree <topic>`, not an ad-hoc
  variable-laden one-liner. It symlinks the dependencies (`.venv`,
  `node_modules`, `occ`, the wasm-pack tool) and copies the solver WASM, so a
  branch's `just wasm` rebuilds only its own copy and never the solver other
  trees test against. Variables inside a recipe are fine; only the command
  line is checked.
