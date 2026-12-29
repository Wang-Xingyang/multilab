# Development, Deployment, And Troubleshooting

## Workspace

Clone the repository and run commands from its root (`multilab/`). The local lab provider requires Linux/WSL; on other hosts, connect an SSH lab. Tutorial content defaults to the bundled `builtin-tutorials/` directory, or you can point `TUTORIALS_DIR` at another directory.

## Local Setup And Deployment

The regression suites point `TUTORIALS_DIR` at `tests/fixtures/tutorials`, the shared test/acceptance tutorials (`c-debug-lab`, `python-data-lab`, `web-preview-lab`, `notebook-workbench-lab`, `diagnostics-lab`) updated together with the player contract. The dev server defaults to the bundled `builtin-tutorials/` directory (`welcome-lab-zh-hans` and `welcome-lab-en`, which only need bash); set `TUTORIALS_DIR` in `server/.env` to point at your own tutorials directory.

MultiLab is currently optimized for local development and personal use. The supported path is a Node backend on the host/WSL, a lab connected via local shell or SSH, and tutorial content loaded from a local tutorials repository or `.mlab` packages.

```bash
cd multilab
npm install
cp server/.env.example server/.env
npm start
```

Open:

```text
http://localhost:3000
```

Windows desktop shell (Electron): `npm run desktop:dev` runs the app from the working tree and `npm run desktop:dist` packages Windows x64 installers on Windows (`electron-builder.yml`). Desktop settings (tutorial directory, runtime data directory, port) live in `config.json` under the OS user data directory (`%APPDATA%\MultiLab\config.json` on Windows, `~/.config/MultiLab/config.json` on Linux) and are editable from the MultiLab brand menu (Desktop settings) or `Ctrl+,`. On Windows the local lab is unsupported, so connect an SSH lab (for example WSL Ubuntu with `sshd`). See `docs/desktop.md`.

On Linux/WSL the server boots with the `local` lab provider. On other hosts, or to use another Linux machine, open the environment popover and connect an SSH lab (host, port, username, password).

The lab is a student-provided machine: this WSL/computer through the `local` provider, or a Linux machine over SSH. Do not add player features that only work on one workspace strategy.

The environment popover shows the active provider, the loaded tutorial package, and the tool checks declared in the tutorial's `runtime_requirements.commands`. Tools are probed, not installed: install the required commands (with compatible versions) on the connected machine before learners use the tutorial.

`server/.env`:

```text
HOST=127.0.0.1
PORT=3000
# TUTORIALS_DIR=../my-tutorials   # optional; defaults to the bundled builtin-tutorials
RUNTIME_STATE_DIR=../.multilab-data
PACKAGE_LIBRARY_DIR=../.multilab-data/packages
```

Leaving `TUTORIALS_DIR` unset uses `builtin-tutorials/` in the repository root; when you do set it, relative paths are resolved from `server/`.

`HOST` defaults to `127.0.0.1`, so the server only accepts connections from this computer. Setting `HOST=0.0.0.0` or a LAN IP exposes an unauthenticated service: anyone who can reach the address can run commands on the connected lab, and the startup banner prints a warning. For remote access keep the loopback default and forward the port with an SSH tunnel (`ssh -L 3000:127.0.0.1:3000 user@server`). WSL2 forwards `localhost` to Windows by default.

SSH connection fields (host, port, username) are stored in the runtime state directory by the environment popover; passwords are never written to disk and are kept only in memory for the active SSH connection. Disconnect, switching to the local lab, or changing the connection target clears the in-memory password, and every explicit connect attempt requires entering the password again (`ssh_auth_missing` otherwise). A failed connect attempt while no SSH connection is active also clears the attempted password; while an SSH connection is already active, a failed reconnect attempt is staged and discarded without disturbing the active connection or its password. Connect attempts are prepared as a candidate session (`prepareConnection`) and only committed after the environment switch succeeds; failures record a sanitized `connection.error`/`error_code` and keep the SSH form expanded with the localized error shown by toast, not an inline popover alert. Local-lab actions read `local_lab_initialized` (whether the native `~/.multilab` directory exists) so the UI says Create local only before first initialization and Use local afterward.

Optional development variables (set in `server/.env` or the shell):

```text
MULTILAB_DEV_TOOLS=1            # runtime trace API/UI; default on unless NODE_ENV=production
MULTILAB_SIMULATE_SSH=1         # startup default for development stand-in SSH on the local machine
MULTILAB_SIMULATE_SSH_MS=120    # initial simulated latency per transport call (default 120)
MULTILAB_SCRIPT_DEPLOY=session-cache  # opt-in; default on-exec deploys every run
MULTILAB_NOTEBOOK_PYTHON=~/miniconda3/envs/myenv/bin/python3  # fallback notebook kernel bridge Python for local/simulated-SSH labs when no environment is selected (default python3)
```

### Python Environment Selection

The environment popover's `Python environment` selector discovers interpreters on the connected lab and lets the learner pick one per tutorial. Discovery uploads `server/runtime/environment_probe.py` to the lab and runs it with the lab's `python3` (Python standard library only; no installs and no network calls). It reports system `python3`, an active `VIRTUAL_ENV`, conda environments (`conda env list --json`, common miniconda3/anaconda3/miniforge3/mambaforge/`/opt/conda` installs, and `CONDA_EXE`), and Python interpreters referenced by kernelspec directories (`~/.local/share/jupyter/kernels`, `~/.jupyter/kernels`, `/usr/local/share/jupyter/kernels`, `/usr/share/jupyter/kernels`, `JUPYTER_PATH`, and conda environments' `share/jupyter/kernels`; only Python kernelspecs are accepted). Each interpreter is asked for its version and `ipykernel`/`jupyter_client` availability through `importlib.util.find_spec` (5 s timeout per interpreter); environments are deduplicated by `os.path.realpath` of the interpreter. Arbitrary venv paths that are neither active nor registered as a kernelspec are not discovered, and no environment is created or modified.

Selections are stored per provider and tutorial source key in `<runtimeStateDir>/python-environments.json` (`{"selections":{"<provider>|<tutorialKey>":{...}}}`); no selection means the lab default `python3`. The selected environment is applied by prepending its `bin/` directory to `PATH` and exporting `CONDA_PREFIX`/`CONDA_DEFAULT_ENV`/`CONDA_SHLVL=1` for conda or `VIRTUAL_ENV` for venv environments on local process spawns and the local rcfile, and on SSH command/PTY prefixes and the remote rcfile. `SaveService`, `CommandService`, `DiagnosticsService`, the terminal WebSocket, and `NotebookKernelService` apply the active tutorial's selection before running; tool/package probes and package/tool-version caches are keyed by the selected environment, and changing the selection clears both caches. The notebook bridge starts from the selected environment's interpreter (`session.pythonEnv.python`); its Jupyter `KernelSpecManager` (`SelectedPythonKernelSpecManager`) launches `ipykernel_launcher` with the same interpreter. Switching the selector saves the current step, shuts down any running notebook kernel, persists the selection, and reconnects the terminal WebSocket. Discovery results are cached in memory for 30 s per provider/host/port/username/session lifecycle; request `GET /api/runtime/python-environments?tutorial=<id>&refresh=1` or reopen diagnostics to refresh.

API:

```text
GET  /api/runtime/python-environments?tutorial=<id>[&refresh=1]
POST /api/runtime/python-environment { tutorial, key }   # empty key restores default python3
```

Notebook kernel bridge development: the default test suites point `MULTILAB_NOTEBOOK_PYTHON` at `tests/fixtures/fake-notebook-bridge.mjs` and stub environment discovery, so they are deterministic and do not need `ipykernel` or conda. For manual real-kernel testing on this machine, start the server and select your conda/venv environment in the environment popover (or set `MULTILAB_NOTEBOOK_PYTHON` as a fallback before selecting one), for example:

```bash
cd multilab/server
MULTILAB_NOTEBOOK_PYTHON=$HOME/miniconda3/envs/myenv/bin/python3 npm start
```

Before real SSH notebook acceptance, install `ipykernel`, `jupyter_client`, and the tutorial packages (for example `numpy`) into the lab machine's Python environment you intend to select (for example, a minimal VM's system Python may not include `ipykernel` yet). Selecting a conda/venv environment applies to SSH commands, the remote terminal rcfile, package probes, and the SSH notebook kernel.

### Development Runtime Trace And Simulated SSH

When dev tools are enabled (the default outside production), the header shows a floating runtime call trace button. Opening it polls `GET /api/dev/trace` while visible; `POST /api/dev/trace/clear` clears the in-memory entries (the in-memory trace retains at most 400 entries and drops the oldest; sequence numbering continues after clear/restart). The panel opens at a fixed default size and only changes size when manually dragged or resized. It includes KPI cards, a per-event latency timeline bar chart with provider colors and striped simulated-delay segments, grouped operation/source bars, and the raw detail list; the timeline chart is always drawn (grid/axes with no bars when empty), timeline/breakdown/detail sections keep fixed heights, clicking a timeline bar locates its detail row, a header window selector limits the chart to the most recent 15/30/60/120 entries or All (default Last 60 calls), and the toolbar filter hides `watch:find-poll` noise from the view without clearing the trace. Empty traces and filter-empty results keep the same fixed layout with placeholders in the breakdowns and detail list. The detail list scrolls internally and preserves its anchored visible row when new entries arrive; wheeling up while it is already at its top chains to the panel content scroller just like wheeling over other parts of the panel. The panel stays open across outside clicks and other header menus; its toolbar can be dragged, all four edges and four corners resize in their respective directions, and the window may move mostly offscreen to the left, right, or bottom while retaining a small visible strip. Its top edge stays inside the viewport so the toolbar remains reachable to move it back. The trace records logical `RuntimeSession` calls (not only lab/SSH communication) with provider, operation, reason, duration, simulated delay, bytes, and skip/error summaries, without file contents or secrets. Reasons come from HTTP routes, WebSocket terminal/command/input handlers, and the find-polling watcher. With `MULTILAB_DEV_TOOLS=0` (or production default) the button stays hidden and all dev endpoints return 404 `not_found`.

The collapsible debug section inside the panel calls `GET/POST /api/dev/settings` and applies changes to the current process only (restart returns to environment variables):
- Toggle simulated SSH at runtime (preserves the current step, reconnects the terminal/workspace, and reloads diagnostics when local is active). The setting only affects the local provider; while real SSH is active it does not mark the runtime as simulated and only changes future local selections. Switching back to the local lab disposes the inactive SSH session so the environment popover never shows a local lab and an SSH connection as active together.
- Simulated SSH latency presets: `0` (copy workspace/find polling without delay), `30` (LAN/local proxy), `120` (regular SSH, default), `250` (remote region), `500` ms (poor network), plus a custom integer `0..5000 ms` per logical call.
- Script deployment cache mode: `on-exec` (default, deploy every run) or `session-cache` (reuse identical uploads within a session lifecycle; invalidated on mode switch/reconnect/content/path changes).
- Tool-version probe cache TTL: `0` (disabled), `30s`, `60s` (default), or `300s`; changing it clears the probe cache.
- Workspace find-polling interval: default unified `5s` for both host-local and copy workspaces, or an explicit override in `250..60000 ms` (active watchers restart).

Use simulated SSH to exercise copy-workspace behavior, find polling, and trace/delay UI without a remote machine:

```bash
cd multilab/server
MULTILAB_SIMULATE_SSH=1 MULTILAB_SIMULATE_SSH_MS=120 npm start
```

Simulated SSH still uses the local shell, but runs with the copy workspace strategy in an isolated `<RUNTIME_STATE_DIR>/simulated-ssh/workspace` directory, stores temp scripts under `simulated-ssh/simulated-ssh-tmp/`, and rewrites canonical `/home/student/workspace` arguments/scripts. The diagnostics/environment UI marks it as simulated only while the simulated-SSH local provider is the active runtime; with real SSH active, diagnostics still report `provider: "ssh"`, `simulated_ssh: false`, and the real connection state. It does not test a real SSH transport; real SSH acceptance and latency checks remain opt-in via `npm run test:ssh` against a reachable lab.

Declared command scripts are deployed by `CommandScriptDeployment`. The default `on-exec` mode deploys on every execution. On SSH, scripts up to 48 KiB travel inside the same SSH call that runs them (traced as `inline-script` on `runCaptured`/`attachCommand`); larger scripts and local sessions use a separate `uploadScript` call. `MULTILAB_SCRIPT_DEPLOY=session-cache` skips re-uploading when the same session lifecycle epoch has the same content at the same remote path; content/path changes, session replacement, SSH dispose/reconnect, or explicit invalidation force a new upload. Keep `on-exec` as the default until measurements show caching is worthwhile.

### Local Docker SSH Lab Fixture

`tests/fixtures/ssh-lab/` contains a disposable Ubuntu 24.04 SSH lab (`openssh-server`, `build-essential`, `file`, `gdb`, `python3`, `python3-ipykernel`, `python3-numpy`, `nodejs`, `npm`) and a management script. Requires Docker Desktop WSL integration or a reachable Docker daemon. The notebook packages let `npm run test:ssh` exercise the real remote notebook kernel path without installing anything on the host.

```bash
cd multilab/tests/fixtures/ssh-lab
./lab.sh start
./lab.sh status
./lab.sh stop
./lab.sh restart
./lab.sh rebuild
./lab.sh logs
```

Defaults: container `multilab-ssh-lab`, image `multilab-ssh-lab:24.04`, loopback target `lab@127.0.0.1:2222`, temporary password `lab-local-only-2026`. `rebuild` recreates the container and clears its home. Override with `SSH_LAB_CONTAINER`, `SSH_LAB_IMAGE`, and `SSH_LAB_PORT`. The container is bound to `127.0.0.1` only and is intended for local checks, not shared deployment.

### Production Notes

Running arbitrary tutorial code for other users is not safe with the current prototype.

Before any shared or public deployment:

- isolate each learner in a separate OS account, VM, or container outside MultiLab;
- add resource limits and clean up lab processes;
- restrict SSH credentials; MultiLab pins SSH host keys trust-on-first-use in `<runtimeStateDir>/ssh-known-hosts.json` and rejects changed keys (`ssh_host_key_mismatch`), but verify and manage that file for shared deployments;
- add cleanup and quota management for saves and packages.

For now, treat MultiLab as a local-first tool. See `docs/architecture.md` for known open work.

## Checks

```bash
cd multilab
find server client/js shared tests -name '*.js' -not -path '*/node_modules/*' -print0 | xargs -0 -n1 node --check
for d in builtin-tutorials/*/ tests/fixtures/tutorials/*/; do python3 docs/multilab-tutorial-skill/scripts/validate_tutorial.py "$d"; done
npm test
npm run test:ui
node -e "const fs=require('fs'); const vm=require('vm'); const html=fs.readFileSync('client/index.html','utf8'); const scripts=[...html.matchAll(/<script>([\\s\\S]*?)<\\/script>/g)].map(m=>m[1]).join('\\n'); new vm.Script(scripts); console.log('inline script syntax OK');"
```

`npm test` runs copy check (all UI copy keys exist), smoke tests, and route tests. `npm run test:ui` runs Playwright tests against an ephemeral server and writes screenshots to `tests/screenshots/`. None of these run real SSH tests; notebook tests use the fake bridge fixture instead of a real kernel (plus a fake `jupyter_client` module for the bridge signal test), and Python environment tests use stubbed discovery output or temporary fake environments. The P0 coverage audit and added regression cases are summarized in `docs/test-coverage.md`. Real notebook/SSH behavior (remote kernel execution, interrupt/restart, SSH drop recovery, and remote kernel cleanup) is exercised by the opt-in `npm run test:ssh` against the Docker SSH lab fixture.

Real SSH acceptance and latency check (requires a running SSH lab; defaults to the local Docker fixture above):

```bash
cd multilab/server
npm run test:ssh
```

Use the same script against another lab (Windows OpenSSH, WSL sshd, VirtualBox VM, remote host) by overriding the target and writing a JSON report for comparison:

```bash
cd multilab/server
SSH_LAB_HOST=127.0.0.1 SSH_LAB_PORT=2223 SSH_LAB_USER=lab SSH_LAB_PASSWORD=secret \
  npm run test:ssh -- --label wsl --json /tmp/ssh-wsl.json
```

The check records correctness assertions plus `metrics_ms` for connect, diagnostics, step load, captured test, terminal WebSocket ready, interactive run, terminal roundtrip, tree list, `tutorial_event` notification and visible tree refresh after a terminal-created file, terminal file edit flush to the host snapshot (`file.write` via terminal `printf`, `file.read` via `POST /api/fs/read`), reconnect, and the `notebook-workbench-lab` fixture path (`notebook.stepLoad`, `notebook.envList`, `notebook.envSelect`, `notebook.execute`, `notebook.interrupt`, `notebook.restart`, `notebook.sshRecovery`). The `tests/fixtures/tutorials/notebook-workbench-lab` assertions load steps `01-notebook-tour` then `02-edit-and-run`, discover and select `system:python3` (with `ipykernel`/`jupyter_client` and satisfied `numpy` package probes), run real `ipykernel` cells printing the remote `sys.executable` and numpy version, interrupt a `time.sleep` cell, restart the kernel and verify the next execution count starts at 1, forcibly close the SSH client and verify the local bridge closes and the next `notebook_execute` auto-reconnects and succeeds, and finally close the WebSocket and confirm the remote lab has no leftover `ipykernel_launcher` or bridge process. Free-shell prompt completion emits an internal OSC marker handled by the terminal WebSocket, so terminal-created files refresh without waiting for the find-polling interval; the lab machine still only needs sshd and its bash/tool environment (plus `ipykernel`/`jupyter_client`/the tutorial Python packages for notebook steps), with no MultiLab-side install beyond the existing `~/.multilab/` workspace state. The script uses a temporary HOME/state directory, but it reuses the target account's `~/.multilab/workspace` for the active step: use a dedicated test account or an idle lab when benchmarking. Latency metrics are reported for comparison; only correctness and timeouts fail the run.

## Current Architecture Boundaries

- Tutorials require `multilab.json`.
- Frontend uses `step.commands`.
- Interactive execution uses WebSocket `type: "command"`; captured execution uses `POST /api/commands/run`.
- `runtime_requirements.commands` and optional `packages.python`/`packages.npm` are evaluated by `server/runtime/RuntimeRequirements.js`; local and SSH providers probe only declared commands and valid packages (`server/runtime/PackageProbe.js`). `platform`/`capabilities` produce diagnostic warnings through `server/runtime/RuntimeCompatibility.js` and never gate commands.
- `server/index.js` is bootstrap only; config lives in `server/config.js`, service wiring in `server/composition.js`, Express setup in `server/app.js`, runtime boot in `server/boot.js`, shared HTTP/WebSocket server startup in `server/runtimeServer.js` (`createRuntimeServer`, `listenRuntimeServer`, and `startRuntimeServer`, which boots the selected runtime, owns the external workspace watch lifetime through `workspaceService.startExternalWatch()`/`stopExternalWatch()` tied to server close, and listens), routes in `server/routes/`, and the WebSocket protocol in `server/ws/` (`socketServer.js` (`attachSocketServer`) routes messages to `TerminalConnection.js` for terminal/command lifecycle, `notebookSocket.js` for notebook kernel requests, and `tutorialEventBroadcaster.js` for tutorial event broadcast). Notebook execution uses `server/services/NotebookKernelService.js` with `NotebookKernelQueue.js` (FIFO job queue, epoch cancellation and `job_done`), `NotebookKernelJobRunner.js` (job validation, cell execution and client event mapping), `NotebookKernelBridgeManager.js` (bridge lifecycle and reuse), `NotebookBridge.js` (bridge process protocol), `NotebookKernelCleanup.js` (orphan kernel cleanup scheduling), and `NotebookOutput.js` (output caps and sanitization), and the lab-side `server/runtime/notebook_bridge.py` over `RuntimeSession.openProcess`. Host snapshot views live in `StepSnapshotView.js`, step transitions in `StepLifecycleService.js` (`StepLoadPlanner.js` for editable state and step file planning, `StepStatePresenter.js` for step state response shaping, `StepArchiveService.js` for archive and save metadata), workspace watch handles in `server/workspace/WorkspaceWatcher.js` (`WorkspaceService` delegates `startExternalWatch`/`stopExternalWatch`, poll interval, and watcher restart to it), and shared workspace summary shaping in `server/workspace/WorkspaceSummary.js`. Runtime sessions implement the full `REQUIRED_SESSION_METHODS` contract in `server/runtime/RuntimeContract.js`; `RuntimeSession` provides explicit defaults for unsupported capabilities so services call methods directly instead of probing for presence. Python environment selection uses `server/services/PythonEnvironmentService.js`, `server/runtime/PythonEnvironment.js`, and the lab-side `server/runtime/environment_probe.py`; providers/sessions apply the selection through `setPythonEnvironment(env)`/`pythonEnv`.
- Frontend modules use direct ES module imports (no global controller/action registry) and keep the module import graph acyclic, with `client/js/app.js` as the composition root; cross-module actions are injected through small setters in `app.js` when needed to avoid back-imports. State lives in the plain shared object `client/js/state.js` (slices in `client/js/state/`) with explicit sync rather than a change-subscription layer. Async step-scoped callbacks consume `captureStepIdentity()` and guard stale work with `isSameStepIdentity`, alongside event scope helpers (`currentEventScope`). The notebook panel is split into `notebook-state.js` (shared panel/kernel state), `notebook-model.js` (cell ids, empty-cell creation, serialization, code-language mapping), `notebook-output.js` (saved output rendering), `notebook-cell-dom.js` (shared cell DOM helpers), `notebook-editors.js` (Monaco/textarea editors and layout), `notebook-chrome.js` (toolbar and kernel/notebook chrome rendering), `notebook-cells.js` (cell DOM and cell actions), `notebook-panel.js` (panel refresh, disk sync/reload, add-cell entry points), `notebook-kernel.js` (execution protocol and live output), `notebook-host.js` (step save functions injected by `app.js`), and `notebook.js` (public API/coordination). Notebook modules do not import `step-actions.js`; the step flow imports `notebook.js` one-way, and host save callbacks are passed to `initNotebook({ saveCurrentStep, saveFile })` from `client/js/app.js`.
- Learner-visible UI copy lives only in `client/js/messages.js` (`t('group.key')`), validated by `tests/check-copy.mjs`.
- Local and SSH runtimes are separate `RuntimeProvider` implementations; new player features should target `RuntimeSession`/`WorkspaceService` rather than local-only details.
- Docs live under `docs/`. Keep `docs/architecture.md`, `docs/tutorial-authoring.md`, and `docs/multilab-tutorial-skill/` in sync with behavior changes. Planned work belongs in `docs/architecture.md` (Planned Work And Open TODOs).

## Troubleshooting

### No Tutorials Listed

By default the server reads the bundled `builtin-tutorials/` directory (containing `welcome-lab-zh-hans` and `welcome-lab-en`); no `TUTORIALS_DIR` value is required. If `server/.env` or your shell sets `TUTORIALS_DIR`, remove it or point it at the right directory (relative paths are resolved from `server/`), then restart the server.

Then verify each tutorial has:

```text
multilab.json
steps/
```

Run:

```bash
cd multilab
python3 docs/multilab-tutorial-skill/scripts/validate_tutorial.py builtin-tutorials/welcome-lab-zh-hans
```

### Lab Not Connected

The terminal shows `lab_unconfigured` or startup says `Lab: not connected` when no runtime session is ready.

Check the environment popover and the diagnostics API:

```text
GET /api/diagnostics?tutorial=welcome-lab-zh-hans
GET /api/lab/connection
GET /api/runtime
```

For a local lab:

- confirm the server runs on Linux or WSL (`local` provider is Linux-only);
- confirm `bash` is available;
- confirm the server process can create `~/.multilab/` and read the workspace.

### Outdated Or Missing Tools In The Environment Popover

The environment popover lists one row per command declared in `runtime_requirements.commands` and one row per valid package declared in `runtime_requirements.packages` (named `python:<name>` or `npm:<name>`):

- `Satisfied`: the command/package was found and its detected version meets the requirement;
- `Version mismatch`: the command/package exists but the detected version does not meet the constraint;
- `Missing`: the command/package was not found on the connected machine.

Only declared commands are probed (if none are declared, only `bash` is checked); package checks run only for valid names under `python` (installed distribution metadata via `importlib.metadata`) and `npm` (global packages under `npm root -g`), and never install packages or use the network. While offline, declared commands and packages are rendered with version `Unknown` and state `Not connected`. Install or upgrade the missing tool/package on the connected lab machine and reopen the environment popover. Check the raw result in `GET /api/diagnostics?tutorial=<id>` under `runtime.probe.details.checks` and `runtime.probe.details.package_checks` (`name`/`manager`, `version`, `found`, `requirement`, `satisfied`).

Version constraints support `>=`, `<=`, `==`/`=`, `>`, and `<`. A `Platform and capabilities` row under the `Tutorial package` block's `Requirements` sub-section adds borderless diagnostic compatibility rows from `runtime.compatibility` for declared `platform`/`capabilities` (`tty`, `compile`, `debug`, `signals`); mismatched platforms, unsupported/unknown capabilities, and offline state are warnings/unknown only and never block commands. `runtime.readiness` combines the session, probe checks, and compatibility warnings into `ready` / `blocked` / `offline` plus an `issues` list; when it is not `ready`, the top-bar environment button turns red, its `data-runtime-state` reflects the state, its tooltip names the unmet conditions (such as `Missing tools iverilog` or `Missing packages python:numpy`), and the environment hero badge shows `Not ready` instead of `Ready to run`. Probe reasons include `local-shell`, `local-tools-missing`, `local-packages-missing`, `bash-missing`, `local-unavailable`, `ssh-ready`, `ssh-tools-missing`, `ssh-packages-missing`, `ssh-unconfigured`, and `ssh-failed`.

### SSH Connection Fails

Open the environment popover, expand the SSH settings disclosure, and check host, port, username, and password.

- Verify the machine is reachable: `ssh user@host`.
- Verify `sshd` is running and allows password authentication.
- For a WSL lab on the same Windows machine, `127.0.0.1` with the WSL SSH port is usually the simplest target.
- Confirm the SSH account can create `~/.multilab/workspace` and has the tools required by the tutorial (`gcc`, `bash`, and so on).
- Read the error code returned by `/api/lab/connection` or `/api/diagnostics`: `ssh_auth_failed` means the username or password was rejected; `ssh_connect_failed` means the host/port/network could not be reached; `ssh_refused` means the port is closed; `ssh_reset` means sshd did not respond.

Passwords are held only in memory for the active SSH connection and are cleared on disconnect, switching to the local lab, or changing the connection target (and on a failed attempt when no connection is active); after a server restart or after ending the connection, reconnect with the password (or configure the lab for key authentication as supported). A failed reconnect attempt does not disconnect an already-active SSH connection; the error is surfaced by the toast and the SSH form stays open for retry.

### Python Environment Missing Or Probe Failed

The environment popover shows `Python environment` with `Default (python3 from lab machine PATH)` plus every discovered environment (`System Python`, `conda`, `venv`, `Kernel`) only for tutorials that declare a Python need (`language` python, `packages.python`, a `python*` command requirement, or a step `notebook_file`); other tutorials hide the sub-section and skip discovery. The label under the selector shows the fixed interpreter path or `No fixed interpreter: Use python3 from the lab machine PATH`. If it shows `No available Python environments detected` or `Failed to probe lab machine Python environments`, check:

- the connected lab has a working `python3` in `PATH`; discovery runs the uploaded `environment_probe.py` with it;
- conda environments appear when `conda` is on `PATH`, at a common location (`~/miniconda3`, `~/anaconda3`, `~/miniforge3`, `~/mambaforge`, `/opt/conda`, or `CONDA_EXE`), or when registered as a Jupyter kernelspec; venvs appear when activated (`VIRTUAL_ENV`) or registered as a kernelspec;
- `GET /api/diagnostics?tutorial=<id>` exposes whether discovery ran under `runtime.uses_python` and the raw discovery result under `runtime.python_environments` (`environments`, `selected`, `session_ready`, and `error`; `null` when skipped), and `GET /api/runtime/python-environments?tutorial=<id>&refresh=1` forces a fresh probe;
- if the selected environment is later removed from the lab, the selector keeps the saved value with a warning (`Selected environment not detected on lab machine`); choose another environment or `Default (python3 from lab machine PATH)` to clear it.

Probe failures do not block the player: commands and notebooks fall back to the saved selection only when it exists; select `Default (python3 from lab machine PATH)` to return to the lab's default interpreter.

### Notebook Kernel Unavailable Or Exited

The notebook panel shows `notebook_kernel_unavailable` when the lab Python cannot import `ipykernel`/`jupyter_client`, and `notebook_kernel_exited` when the kernel bridge process exits unexpectedly (the status chrome shows `Kernel: stopped`). Check:

- the tutorial declares `ipykernel` and `jupyter_client` (and its imported packages) in `runtime_requirements.packages.python`, and the environment popover shows them as `Satisfied` under the selected Python environment;
- the selected environment is the intended interpreter; change it in the environment popover's `Python environment` selector (default `python3`). For local/simulated-SSH labs, `MULTILAB_NOTEBOOK_PYTHON=/path/to/python3` remains the fallback when no environment is selected;
- for SSH labs, install `ipykernel`, `jupyter_client`, and tutorial packages into the selected remote environment (or activate/register that environment so it is discovered);
- the kernel is restarted on step switch/reset/solution, environment switch, Python environment change, session drop, and WebSocket close; use the notebook toolbar's restart button after fixing the environment.

### Frontend Script Errors

Run the inline script parser:

```bash
cd multilab
node -e "const fs=require('fs'); const vm=require('vm'); const html=fs.readFileSync('client/index.html','utf8'); const scripts=[...html.matchAll(/<script>([\\s\\S]*?)<\\/script>/g)].map(m=>m[1]).join('\\n'); new vm.Script(scripts); console.log('inline script syntax OK');"
```

### Commands Do Not Run

Confirm the step has a command in `multilab.json`:

```json
{
  "id": "run",
  "type": "run",
  "script": "steps/01-example/commands/run.sh",
  "terminal": "interactive"
}
```

Check:

- `script` is package-relative;
- script file exists;
- `terminal` is `interactive` for the Run button;
- captured commands use `POST /api/commands/run`;
- the active lab user has permission to run the required tools;
- every previous tutorial step is complete before exercise commands are enabled.

### Log Timestamps

The logs popover renders browser-local time in 24-hour `HH:MM:SS`. Entries store full ISO UTC timestamps internally, and formatting converts them to the browser's timezone at render time; a mismatch between the displayed time and the system clock usually means the browser timezone differs from the machine clock, not a clock bug in the server.

### Terminal Garbled Output

Terminal output is UTF-8 text streamed over `/ws`. If output is garbled, check the SSH server locale or the local shell environment (`LANG` / `LC_ALL`), and avoid binary output in interactive commands.

### Resetting Runtime State

Runtime saves live under:

```text
multilab/.multilab-data/
```

That directory also stores SSH connection settings and imported packages, not only progress. Delete only the specific saves under `.multilab-data/saves/` (or the whole directory) when intentionally resetting local state.

## Git Notes

Do not create commits unless explicitly requested.
