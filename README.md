# MultiLab

MultiLab is a step-by-step interactive player for tutorial packages.

A tutorial package is a directory or an `.mlab` (zip) archive that can be generated with AI. The player presents its steps and runs real commands in a real terminal on a local or SSH Linux lab, so learners practice actual toolchains rather than only reading text or editing code. The player is the product. The student brings the lab (this computer, WSL, VirtualBox, cloud, or their own container). Tutorial packages use `multilab.json`. Browser ↔ player is HTTP/WebSocket. Player ↔ lab is SSH or local spawn. The repository ships built-in welcome tutorials under `builtin-tutorials/welcome-lab-zh-hans/` and `builtin-tutorials/welcome-lab-en/` (the default tutorial directory); the shared test/acceptance tutorial packages live under `tests/fixtures/tutorials/` and are updated together with the player contract.

## Positioning

Today's AI assistants can generate explanations, code, exercises, and interactive pages, but learners still lack a player that turns that output into a coherent, runnable lesson. MultiLab is that player: AI can generate tutorial packages with the self-contained skill in [`docs/multilab-tutorial-skill/`](docs/multilab-tutorial-skill/), and the player integrates the instructions, starter files, checks, previews, notebook cells, and real lab shell into one step-by-step workspace.

- **Compared with notebook environments such as JupyterLab**, MultiLab is not a general-purpose computing notebook. Its unit is a tutorial package with ordered steps, checks, reference solutions, and guided panel layouts; a lesson can still use a notebook panel when the lab provides a Jupyter kernel.
- **Compared with hosted interactive lab platforms**, MultiLab is local-first and single-user. It does not provision images, enforce quotas, or host multi-tenant classrooms; instead it drives an existing local shell or SSH Linux lab that the learner supplies, so real toolchains, privileges, and datasets stay on that lab.
- **Compared with a plain terminal, notes, or an IDE**, MultiLab adds reproducible tutorial packages, step gating, per-step saves/reset/solution, workspace sync between the editor and lab, preview panels, and progress archives, while keeping the terminal as a real PTY on the lab.

In short: MultiLab is the player for AI-generated tutorial packages on a lab you already have, not a hosted lab, a notebook server, or a cloud IDE.

## Screenshots

![MultiLab player showing tutorial instructions, an edited Python file, a passing check result, and lab terminal output](docs/assets/screenshots/hero.png)

![Notebook workbench with editable code cells, kernel status, and saved text, HTML table, and chart outputs](docs/assets/screenshots/notebook.png)

![Full player view with the Environment popover showing the lab machine, Python environment, tutorial package, and satisfied tool and package checks](docs/assets/screenshots/environment.png)

![Full player view with the tutorial picker open over the workspace, listing bundled and directory tutorial packages](docs/assets/screenshots/catalog.png)

![Tutorial, editor, preview, terminal, and notebook panels visible together in one workspace](docs/assets/screenshots/panels.png)

## Current Status

The player connects to a student-provided lab over SSH or runs commands locally on this computer. The current host/runtime/package architecture is documented in `docs/architecture.md`.

This repository is an early prototype of the MultiLab host:

- frontend: `client/index.html` shell plus no-bundler ES modules under `client/js/` (shared `state` / `messages`, feature modules, views under `client/js/views/`, Monaco + xterm.js);
- backend: Node ESM services composed in `server/composition.js` and mounted by `server/app.js` + `server/ws/socketServer.js` (Express + WebSocket);
- runtime: `RuntimeProvider` implementations for a local shell on this computer and an SSH connection to a Linux lab; `RuntimeRequirements` evaluates `runtime_requirements.commands` and optional `packages.python`/`packages.npm` with version constraints; `PackageProbe` checks installed package versions and `RuntimeCompatibility` produces diagnostic-only `platform`/`capabilities` warnings;
- package format: `multilab.json` directories and `.mlab` ZIP packages;
- package sources: development directories under `TUTORIALS_DIR` and imported packages under `.multilab-data/packages/`;
- command model: manifest-declared `commands[]` with script files;
- security: package scripts are resolved inside the validated package directory, and commands run in the connected lab session as the lab user;
- environment: `RuntimeManager` selects the active provider (`local` or `ssh`); SSH host/port/username are configured in the environment popover and saved under the runtime state directory (passwords are never written to disk and are kept only in memory for the active connection);
- python environments: the connected lab's Python environments can be discovered on demand (system `python3`, active `VIRTUAL_ENV`, conda environments, and Jupyter kernelspec Python interpreters) and selected per tutorial in the environment popover (`Python environment`; default follows the lab PATH `python3`, and the selector is hidden for tutorials without a Python requirement). The selection persists under `<runtimeStateDir>/python-environments.json` per provider and tutorial and applies to tutorial commands, the interactive terminal, tool/package probes, and the notebook kernel bridge by prepending its `bin/` directory to `PATH` with `CONDA_PREFIX`/`CONDA_DEFAULT_ENV`/`CONDA_SHLVL` or `VIRTUAL_ENV`; switching saves the current step, restarts the terminal WebSocket, and shuts down any running notebook kernel. Discovery is selection only: it uploads `server/runtime/environment_probe.py` to the lab, installs nothing, and makes no network requests; arbitrary venv paths that are neither active nor registered as a kernelspec are not discovered;
- saves: versioned step files plus `save.json` progress metadata under `.multilab-data/saves/` (host save is durable truth for all steps);
- workspace: `WorkspaceService` keeps the host save as truth. A local lab uses the host save directory directly through a workspace symlink; an SSH lab copies **only the current step** into the remote workspace when the lab holds another step or the host archive content changed, keeps host-only saves local, reads dirty lab files back after terminal/command operations, and reads workspace views from the host snapshot, flushing dirty lab changes first; file-tree invalidation is server-owned through the tutorial event bus (`TutorialEventBus` / `/ws` `tutorial_event` broadcast, with `workspace.changed`, command lifecycle, step load, terminal prompt completion, runtime session events, and `live_state.changed` from opt-in read-only step `live_state` probes (script, workspace summary, or environment summary)); generated preview files live in a separate ephemeral sidecar (`MULTILAB_PREVIEW_DIR`, `~/.multilab/preview` locally and on SSH, `<runtimeStateDir>/simulated-ssh/preview` for simulated SSH) and are never part of workspace sync/saves/archives; interactive preview commands printing a loopback `MULTILAB_PREVIEW_URL` get an automatic local-only `127.0.0.1` ephemeral port forward over SSH/simulated SSH, cleaned up when the command, WebSocket, step, environment, or session ends; each tutorial also has access to an optional persistent lab-side data directory (`~/.multilab/data/<tutorial-id>`, exported as `MULTILAB_DATA_DIR` to commands, terminals, probes, and notebook kernels) for tutorials that genuinely need datasets, checkpoints, metrics, or caches that outlive the workspace (most tutorials should not use it; the player only provides the path and does not pre-create the directory, so scripts run `mkdir -p "$MULTILAB_DATA_DIR"` when they use it and unused tutorials leave nothing behind); it is mutable shared state across all steps, runs, and same-id package versions, outside the workspace/preview/saves/archives and never cleared by step switches, reset/solution, preview runs, progress clearing, or restarts, so scripts must handle idempotence and learners must clean it up manually if desired (tutorials keep only download links/scripts and should tell learners to save checkpoints periodically);
- panels: packages declare primitives (`tutorial` / `editor` / `terminal` / `web-preview` / `notebook`); the file tree and check results are implicit editor accessories shown whenever `editor` is available and are not declared in panel lists; a step may set `panels` to show a subset; each step supports at most 8 panels (extra declarations are dropped by the player and rejected by `validate_tutorial.py`); the player derives a default slicing-tree layout (tutorial left, editor | preview, terminal bottom, with `notebook` appended when declared) and lets the learner edit the panel topology per tutorial by clicking the arrow on the right of the top-bar toggle group or elsewhere in its wrapper (the editor always shows every panel kind the tutorial can display, keeping hidden panels inactive in their slots; drag a panel onto another block's edge to split it while siblings fill the gap immediately, drop outside to restore, drag splitters for proportions; visibility stays on the top-bar toggles; preferences live under `ml-panel-prefs:<tutorial>`);
- notebook workbench: a step with `notebook_file` pointing to a valid nbformat 4 `.ipynb` under `files/` can declare the `notebook` panel (commonly `default_panels: ["tutorial", "notebook"]`, giving a `(tutorial | notebook)` layout). The panel edits code/Markdown/raw cells (Monaco for code), adds/moves/deletes/converts cells, saves/reloads, syncs disk changes with conflict handling, and renders saved outputs with bounds and sanitization. Through a standard Jupyter protocol bridge (`server/runtime/notebook_bridge.py`, using `ipykernel`/`jupyter_client` on the lab over an optional raw `RuntimeSession.openProcess` channel), the player runs a single cell or all code cells, streams stdout/stderr and `execute_result`/`display_data`/`error` outputs, exposes an execution queue with interrupt and kernel restart, and writes bounded results back to `outputs`/`execution_count` through the normal step save path. The bridge starts with the tutorial's selected Python environment (default `python3`; for local/simulated-SSH labs `MULTILAB_NOTEBOOK_PYTHON` is the fallback when no environment is selected) and launches `ipykernel` from that interpreter, so packages installed in a conda/venv/kernelspec environment match the kernel. Kernel state is per step/tutorial and is shut down on step switch/reset/solution/reload, environment switch, Python environment change, session drop, SSH disconnect, WebSocket close, or kernel exit; saving `.ipynb` never persists kernel memory. Incremental rendering reuses cell DOM/Monaco instances during runs, `requestAnimationFrame`-batched live output, UTF-8-aware truncation, `content-visibility: auto` cells with scroll-bounded outputs, WebSocket reconnect backoff with stale-event guards, bridge signal shutdown and guarded orphan `ipykernel` cleanup (including deferred cleanup after an SSH reconnect and auto-recovery on the next run), `Ctrl/Cmd+Enter` cell execution, and notebook ARIA roles/labels. Tutorials declare `ipykernel`, `jupyter_client`, and their Python packages (for example `numpy`) in `runtime_requirements.packages.python`; notebooks can still run through normal `commands[]` (for example `nbconvert --execute`). Saved `outputs` and `execution_count` are retained in saves/archives but ignored by test hashes, package digests, and `.mlab` archive digests. Widgets, completions, and debuggers remain out of scope.
- top bar: progress popover (tutorial progress bar, per-step status list, `.mlab-save` backup actions), logs popover (session ring buffer with browser-local `HH:MM:SS` timestamps), and environment popover (hero state card, current environment rows, tutorial package, SSH settings); command and package checks are listed per declared requirement with version requirement and status, and `platform`/`capabilities` render diagnostic compatibility chips;
- tutorial Markdown: sanitized GFM with copyable fences and package-relative images; interactive HTML visualizations can live in per-step `preview/` static pages (HTML/CSS/JS/images), be generated by a captured preview command into a server-managed sidecar via `MULTILAB_PREVIEW_DIR` (HTML/CSS/JS/JSON/images/fonts/WASM, read-only preview route), or use the sandboxed `web-preview` iframe (`MULTILAB_PREVIEW_HTML` / `MULTILAB_PREVIEW_URL`; interactive preview commands auto-forward loopback URLs for SSH/simulated SSH);
- checks: `npm test` runs copy check, service smoke suite, and route tests; `npm run test:ui` runs Playwright UI tests.

### Applicability And Boundaries

MultiLab is strongest for CLI-first Linux tutorials where the learner supplies a prepared lab (local shell or SSH): programming languages and algorithms, software engineering, operating systems, compilers, command-line databases/backend APIs, networking/security CLI labs, numerical/scientific batch work, and ECE HDL simulation/synthesis flows. The lab must already have the required tools, permissions, and resources; the player does not provision environments.

It does not provide native GUI/X11 apps, Windows-only EDA toolchains, browser-native execution backends, GPU/cluster scheduling, or multi-user isolation/quotas. The notebook panel supports interactive Python kernel execution through the standard Jupyter protocol when the lab provides `ipykernel`/`jupyter_client`, and the learner can select among the connected lab's discovered Python environments (system, active venv, conda, kernelspec); MultiLab does not create environments or install packages. Widgets, completions/help, debuggers, collaboration, and arbitrary JS output are not supported. See `docs/capabilities.md` for the CS/ECE direction matrix, capability boundaries, and deferred work.

Official product names in Chinese and English are listed in `docs/terminology.md`. The current architecture and format docs are in `docs/`.

## Repository Layout

```text
multilab/
  client/
    index.html
    js/
      views/
  server/
    index.js            # bootstrap only
    config.js           # env + paths
    composition.js      # service wiring
    boot.js             # runtime boot + banner
    app.js              # Express app + routers/static
    http/               # AppError + HTTP/WS error middleware
    routes/             # tutorials/runtime/lab/packages/saves/steps/commands/fs
    ws/                 # terminal WebSocket protocol
    runtime/            # RuntimeManager + local/ssh providers + RuntimeRequirements + transport
    services/           # package/save/command/workspace/policy/diagnostics/coordinator
    workspace/          # host-local + copy workspace strategies + watchers
    util/               # shared shell helpers
    package.json
    .env.example
  shared/               # pure logic shared by server and client
  builtin-tutorials/
    welcome-lab-zh-hans/     # bundled Chinese welcome tutorial (default TUTORIALS_DIR)
      multilab.json
      steps/
    welcome-lab-en/     # bundled English welcome tutorial
      multilab.json
      steps/
  tests/                # service/UI/SSH checks + fixtures/ssh-lab + fixtures/tutorials
  docs/
    assets/screenshots/  # README screenshots
    architecture.md
    capabilities.md
    development.md
    tutorial-authoring.md
    multilab-tutorial-skill/
```

Tutorial content defaults to the bundled `builtin-tutorials/` directory. To use your own tutorials, point `TUTORIALS_DIR` at another directory containing one subdirectory per tutorial package (relative paths are resolved from `server/`), or import `.mlab` packages from the tutorial picker.

## Quick Start

Prerequisites:

- Node.js 20+;
- npm;
- a local Linux shell (this computer or WSL) or an SSH-reachable Linux machine with the tools your tutorials need.

Install dependencies from the repository root (npm workspaces installs the server, desktop, and test dependencies into one root `node_modules/`):

```bash
cd multilab
npm install
cp server/.env.example server/.env
```

No `TUTORIALS_DIR` setting is needed to see the bundled welcome tutorial: when it is unset, the server reads `builtin-tutorials/` inside the repository. The default `.env` stores runtime state under `../.multilab-data` and binds the server to `HOST=127.0.0.1` (this computer only). To use your own tutorials, uncomment and set `TUTORIALS_DIR` in `server/.env` to that directory (for example `TUTORIALS_DIR=../../my-tutorials` or an absolute path; relative paths are resolved from `server/`) and restart the server; each subdirectory with a `multilab.json` appears in the tutorial picker. Only set `HOST=0.0.0.0` or a LAN IP if you deliberately want other devices to reach the server: MultiLab has no authentication, so anyone who can reach the address can use the connected lab. For remote access, keep the loopback default and use an SSH tunnel such as `ssh -L 3000:127.0.0.1:3000 user@server`. On Linux/WSL the player uses the local shell; open the environment popover to connect an SSH lab when needed. Development-only options: `MULTILAB_DEV_TOOLS=0|1` (runtime trace API/UI header button, on unless production), `MULTILAB_SIMULATE_SSH=1` with `MULTILAB_SIMULATE_SSH_MS` (initial local simulated copy-workspace SSH mode, default latency 120ms), `MULTILAB_SCRIPT_DEPLOY=session-cache` (opt-in script upload cache; default `on-exec`), and `MULTILAB_NOTEBOOK_PYTHON` (fallback Python interpreter for the notebook kernel bridge in local/simulated-SSH labs when no Python environment is selected; default `python3`; use the environment popover's `Python environment` selector to pick conda/venv/kernelspec environments on local or SSH labs). When dev tools are enabled, the trace panel's debug section can also toggle simulated SSH, latency presets/custom delay, script deployment caching, tool-version cache TTL, and find-polling interval at runtime. See `docs/development.md`.

Start the server:

```bash
npm start
```

Open:

```text
http://localhost:3000
```

### Windows Desktop App

The repository also includes an Electron desktop shell (`desktop/`, `electron-builder.yml`) that runs the same Node player locally and shows it in its own window without an external browser.

```bash
npm run desktop:dev    # run the desktop shell from the working tree
npm run desktop:dist   # package Windows x64 NSIS installer + portable exe (run on Windows)
```

On Windows, local labs are unavailable; connect an SSH lab (a WSL Ubuntu with `sshd`, or a remote Linux machine) from the environment popover. Desktop settings (tutorial directory, runtime data directory, port) are stored in `config.json` under the OS user data directory (`%APPDATA%\MultiLab\config.json` on Windows, `~/.config/MultiLab/config.json` on Linux) and editable from the MultiLab brand menu (Desktop settings) or `Ctrl+,`. Desktop builds run with dev tools off; `MULTILAB_DEV_TOOLS=1` in the launching environment re-enables the trace panel. `.github/workflows/windows-desktop.yml` builds installers on `windows-latest` and attaches them to `v*` tag releases; unsigned builds may show a SmartScreen warning. See `docs/desktop.md`.

## Safety and Disclaimer

MultiLab runs tutorial scripts with real privileges in the lab session you connect and does not sandbox commands. The local lab runs commands as your current OS user; an SSH lab runs them as the SSH user on that remote machine. Tutorial packages (directories or `.mlab` zip archives) can contain arbitrary run/check/preview scripts, so review `multilab.json` and the referenced scripts yourself or with an AI assistant before importing or running packages from others, back up important data, and prefer a disposable VM, container, or test account for untrusted tutorials. Step reset / show answer only restores workspace files in the current step and does not undo changes commands make to the lab. The server listens on `127.0.0.1` without authentication by default; keep it loopback-only and use an SSH tunnel for remote access. MultiLab is provided under the MIT License "as is", without warranties, and you use it at your own risk.

## Tutorial Format

Each tutorial is a directory with a required `multilab.json` manifest:

```text
tutorials/<id>/
  multilab.json
  assets/                 # optional diagrams/screenshots
  steps/
    01-example/
      instructions.md
      files/
        main.c
        analysis.ipynb    # optional step notebook_file (nbformat 4 JSON)
      preview/            # optional static preview page (index.html + relative assets)
      commands/
        run.sh
        test.sh
```

The manifest declares metadata, `runtime_requirements`, panels, steps, `inherit_mode`, and commands. Script content is stored in real files and read only when executed. `runtime_requirements.commands` names the tools the environment popover probes and the version constraints it checks; optional `runtime_requirements.packages` (`python` installed distribution metadata, `npm` global `npm root -g`) probes declared package versions without installing anything; `platform` and `capabilities` add diagnostic compatibility warnings only. Only declared commands and valid packages are probed. Step `instructions.md` may include copyable fenced commands, package-relative images under `assets/` or the step directory, and restricted static HTML.

Interactive visualizations can be static step preview pages under `steps/<id>/preview/` (`index.html` plus relative CSS/JS/image assets); they render automatically on step enter in a sandboxed iframe with `--ml-*` theme variables. A captured `preview` command can also generate a multi-file page in the server-managed sidecar directory passed as `MULTILAB_PREVIEW_DIR` (outside the learner workspace; `index.html` is the entry, with relative CSS/JS/modules/images/fonts/JSON/WASM assets under the same 10 MB/MIME rules); it runs only on explicit Preview clicks and is served read-only through `/api/tutorials/:id/generated-preview/:stepId/*` for the active step generation. The same captured command can still print `MULTILAB_PREVIEW_HTML` plus a self-contained HTML document (captured HTML without a `<base>` can also load relative assets from a sibling `preview/` directory), or `MULTILAB_PREVIEW_URL=http://...` to load a lab-side live URL. An interactive `preview` command can print `MULTILAB_PREVIEW_URL=http://127.0.0.1:<port>/...` from a foreground dev server; the player watches the command PTY, auto-forwards loopback URLs on a `127.0.0.1` ephemeral port for SSH/simulated SSH (local labs load them directly), and closes the tunnel and preview when the command, WebSocket, step, environment, or session ends. No manifest field, command type, or port-selection UI is added. Precedence is URL/HTML output, then generated sidecar directory, then plain text; a declared preview command takes precedence over the static page. Preview UI requires both a preview source and a declared `web-preview` panel: when either is missing, the preview column/toggle and Preview button are all absent. When available, the bottom-bar Preview button reruns the command or reloads the static page.

Notebook steps use an optional `notebook_file` field pointing to a `.ipynb` file under the step's `files/` (relative workspace path, nbformat 4 JSON, at most 500 `code`/`markdown`/`raw` cells), and declare the `notebook` panel (`default_panels: ["tutorial", "notebook"]` is the usual layout). The notebook panel is shown only when both the step has `notebook_file` and the effective panel set includes `notebook`; `.ipynb` files are not opened as editor tabs. The panel edits cells (Monaco for code, textareas for Markdown/raw when writable), saves/reloads the file, syncs external changes, and renders saved outputs with size limits and HTML sanitization. Writable steps can run a single code cell or all code cells against a per-step Python kernel started from the selected Python environment (or default `python3`) through the standard Jupyter protocol (`ipykernel`/`jupyter_client`, declared under `runtime_requirements.packages.python` together with packages such as `numpy`); streaming stdout/stderr, `execute_result`/`display_data`/`error` outputs, interrupt, and kernel restart are supported, and results are written back to the notebook's `outputs`/`execution_count` and saved through the normal step save path. Running cells reuse their DOM/Monaco editors and batch live output; `Ctrl/Cmd+Enter` runs the focused cell, large output areas scroll inside a bounded height, WebSocket reconnects retry with backoff and recover the UI on disconnect, and the remote bridge shuts its kernel down on signals with guarded orphan `ipykernel` cleanup after crashes or SSH drops. Read-only/lecture/offline steps show static cells with only reload and no kernel controls. Normal tutorial commands (`commands[]`, for example `jupyter nbconvert --execute --to notebook --inplace ...`) remain available for batch execution and hidden checks. Test hashes, package digests, and `.mlab` archive digests ignore saved `outputs` and `execution_count`, while saves and `.mlab-save` keep them; `validate_tutorial.py` validates `notebook_file` and the `notebook` panel. The `tests/fixtures/tutorials/notebook-workbench-lab` package is an interactive example.

See `docs/tutorial-authoring.md`.

## Packages and Saves

Development tutorials under `TUTORIALS_DIR` remain openable by id, for example `/api/tutorials/welcome-lab-zh-hans`.

Imported `.mlab` packages are unpacked under:

```text
.multilab-data/packages/<id>/<version>/<digest>/unpacked/
```

They appear in `/api/tutorials` with a digest-derived `source_key` such as `pkg-<sha256hex>`. The tutorial catalog picker lists working-directory and imported packages together (group labels `Tutorial package in the tutorial directory` / `Imported tutorial package`; the `.mlab` wording lives in the import hint); the popover is capped (`max-height: min(70vh, 420px)`) and the list scrolls, with `Import package` pinned at the bottom. Rows have no per-row delete button; remove imported packages through `Manage packages`. Host-path import via `POST /api/packages/import` remains available for automation. The browser remembers the last opened tutorial key in `localStorage` (`ml-last-tutorial`) and restores it on reload when it is still present; otherwise the first entry opens.

Packages are read-only learning material. The environment popover shows the active package id, version, readable source label (`Tutorial package in the tutorial directory` or `Imported .mlab tutorial package`), working directory path for non-imported packages, and digest. Commands run in the active lab session (local shell or SSH) under the lab user's permissions.

Step saves are stored by package identity:

```text
# working-directory tutorial packages (stable across content and version edits)
.multilab-data/saves/<id>/dev/steps/<step>/files/
.multilab-data/saves/<id>/dev/save.json

# imported .mlab packages (content-addressed)
.multilab-data/saves/<id>/<version>/<digest>/steps/<step>/files/
.multilab-data/saves/<id>/<version>/<digest>/save.json
```

Working-directory saves omit the package version, so editing content or changing `version` does not orphan progress. A working-directory `multilab.json` may omit `version`; packing a `.mlab` requires a non-empty `version`.

`save.json` tracks package identity, `current_step`, `visited`, `test_passed`, `test_hash`, `completed`, `editable`, `entered_editable`, `archive_built`, and `updated_at`. Progress can be exported/imported as a `.mlab-save` archive:

```text
POST /api/saves/download { tutorial }   # browser download
POST /api/saves/upload                  # browser upload
POST /api/saves/export { tutorial, path }
POST /api/saves/import { path }
```

Import matches package `id` / `version` / `digest`. Browser upload sends the currently open tutorial key, so when a working-directory tutorial and its packed/imported `.mlab` package share the same identity, progress exported from either side lands in the open package's save; this gives manual save interop between working-directory and packed tutorials. Otherwise if the digest no longer matches but a working-directory tutorial with the same `id` / `version` exists, import falls back to that working-directory save and reports `digest_mismatch`. If the package is missing, import returns `package_missing` and the original `.mlab` must be opened/imported first. Opening the progress or environment popover triggers a silent save of the current step; connecting or disconnecting SSH saves first and returns the reloaded step state so the player updates its workspace generation immediately.

## Checks

Syntax check:

```bash
cd multilab
find server client/js shared tests -name '*.js' -not -path '*/node_modules/*' -print0 | xargs -0 -n1 node --check
```

Service test suite:

```bash
cd multilab
npm test
```

Browser UI test (Playwright Chromium, starts an ephemeral server):

```bash
cd multilab
npm install
npx playwright install chromium
npm run test:ui
```

UI screenshots are written to `tests/screenshots/` by default; override with `ML_UI_SCREENSHOT_DIR=/path/to/dir`.

Tutorial validation:

```bash
cd multilab
python3 docs/multilab-tutorial-skill/scripts/validate_tutorial.py builtin-tutorials/welcome-lab-zh-hans
```

Frontend inline script syntax:

```bash
cd multilab
node -e "const fs=require('fs'); const vm=require('vm'); const html=fs.readFileSync('client/index.html','utf8'); const scripts=[...html.matchAll(/<script>([\\s\\S]*?)<\\/script>/g)].map(m=>m[1]).join('\\n'); new vm.Script(scripts); console.log('inline script syntax OK');"
```

Pack / unpack a tutorial package:

```bash
cd multilab
python3 docs/multilab-tutorial-skill/scripts/pack_mlab.py builtin-tutorials/welcome-lab-zh-hans -o /tmp/welcome-lab-zh-hans.mlab
python3 docs/multilab-tutorial-skill/scripts/unpack_mlab.py /tmp/welcome-lab-zh-hans.mlab -o /tmp/welcome-lab-zh-hans-unpacked
```

## Documentation

- `docs/architecture.md`: current host/runtime/package architecture, planned work, and open TODOs.
- `docs/capabilities.md`: what MultiLab can do today, CS/ECE applicability matrix, capability boundaries, and deferred/out-of-scope work.
- `docs/test-coverage.md`: P0 test hardening coverage audit, P1 diagnostics coverage, notebook coverage, and remaining opt-in/deferred checks.
- `docs/tutorial-authoring.md`: reference guide for the `multilab.json` tutorial package format.
- `docs/development.md`: workspace, local setup/deployment, checks, boundaries, and troubleshooting.
- `docs/desktop.md`: Windows Electron desktop shell, settings entry, config file, and packaging.
- `docs/terminology.md`: official Chinese and English product terminology.
- `docs/multilab-tutorial-skill/`: self-contained Agent Skill for AI tutorial generation (`SKILL.md`, format reference, validator/pack scripts, and template); an AI agent needs only this directory.

Formal documentation is written in English; `docs/terminology.md` is the only bilingual reference (Chinese official UI names with English/code names). The player UI supports Simplified Chinese and English. Tutorial packages are normally generated by AI agents with `docs/multilab-tutorial-skill/`; `docs/tutorial-authoring.md` is the format reference.

## Development Notes

- New execution should go through manifest `commands[]`.
- The lab machine is supplied by the student: this computer over a local shell or a Linux machine over SSH. The player ships as Windows and Linux Node apps, plus an Electron desktop shell for Windows (`desktop/`).
- Keep package scripts inside validated package paths and prefer the connected lab session for execution.
- Prefer service boundaries: PackageService, PackageLibrary, SaveService, WorkspaceService, CommandService, SecurityPolicyService, RuntimeCoordinator, RuntimeManager, RuntimeRequirements.
