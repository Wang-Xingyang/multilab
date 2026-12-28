# MultiLab Tutorial Format Reference

Current format: `multilab.json` manifest plus real files. This reference is bundled with the self-contained tutorial-authoring skill.

## Directory

```text
tutorials/<id>/
  multilab.json
  assets/
  steps/
    01-<slug>/
      instructions.md
      files/
        main.c
        analysis.ipynb    # optional step notebook_file (nbformat 4 JSON)
      solution/             # optional complete workspace snapshot for applying the answer
        main.c
        <unchanged helper files too>
      preview/              # optional static preview page (package-served; not workspace files)
        index.html
        app.js
        style.css
      commands/
        run.sh
        test.sh
      state/                # optional read-only live state probe script(s)
        status.sh
```

`files/` is the learner's starter workspace, `solution/` is a complete replacement snapshot (never a partial patch), `preview/` is package-served static preview content that is not copied into the workspace, and `state/` is for optional read-only scripts referenced by `live_state`.

`files/` and `solution/` may include binary files (for example `.git` fixtures, compiled assets, images, or archives). Workspace, save, package, and `.mlab`/`.mlab-save` IO preserve raw bytes; binary files are hashed by raw content, marked in file listings, and skipped by the browser editor/notebook panel, so edit or inspect them through lab commands. Do not choose a binary file as `entry_file` or expect learners to edit one in Monaco, and keep binary fixtures small.

## Top-Level Manifest Fields

Required:

- `schema_version`: integer, currently `1`.
- `id`: package id, should match directory name.
- `title`: display title.
- `description`: short description.
- `language`: primary language hint for editor extensions, for example `c`, `python`, `javascript`, `systemverilog`, `shell`. It must be a non-empty string; unknown ids produce a validator warning and fall back to `plaintext`. Common teaching extensions are recognized automatically (including `.sh`/`.bash`/`.zsh` as `shell`).
- `steps`: ordered step array.

`version`: semver-like package version. It is optional while authoring a working-directory tutorial and required with a non-empty value when packing a `.mlab`.

`locale`: optional content-language metadata such as `zh-Hans` or `en`. It only lets the player choose a matching package as the initial default tutorial; it never hides other packages from the tutorial selector (`welcome-lab-zh-hans` and `welcome-lab-en` use it).

Recommended:

- `runtime_requirements`
- `default_panels`

`default_panels` names which windows the package needs (`tutorial`, `editor`, `terminal`, `web-preview`, `notebook`). Do not include `file-tree` or `test-results`: the file tree and check results are implicit editor accessories available whenever `editor` is present, and those entries are treated as unknown panel types. It does not set geometry; the player chooses the layout and learners can adjust the panel topology per tutorial. Captured test/check output opens in the implicit check-results panel below the editor. Logs and diagnostics are host chrome, not package windows.

A step may set `panels` to replace that default for that step only. Same types; strings (`"tutorial"`) or objects (`{ "type": "tutorial" }`) are both valid. Omit `panels` to inherit `default_panels`. An algorithm lecture step can use `["tutorial", "web-preview"]`; a later coding step can use `["tutorial", "editor", "terminal"]`; a notebook step can use `["tutorial", "notebook"]`.

Each step supports at most 8 panels. Both `default_panels` and a step's `panels` may declare up to 8 valid package panel entries; `validate_tutorial.py` reports an error above that.

## Runtime Requirements

Example:

```json
{
  "platform": "linux",
  "commands": {
    "gcc": ">=13",
    "gdb": ">=14",
    "bash": ">=5"
  },
  "packages": {
    "python": { "numpy": ">=1.20" },
    "npm": { "typescript": ">=5" }
  },
  "capabilities": ["tty", "compile", "debug", "signals"]
}
```

This describes what the connected lab environment (local shell or SSH machine) needs to run the tutorial. It does not itself install tools or packages.

Probe behavior:

- Only commands listed in `commands` are checked. If `commands` is missing or empty, the player checks only `bash`.
- Supported constraints are `>=`, `<=`, `==`/`=`, `>`, `<`; a missing/empty requirement checks presence. Versions are compared by their first numeric version token.
- Optional `packages` maps managers (`python`, `npm`) to package names and the same constraints. `python` checks packages installed in the selected Python environment; `npm` checks globally installed npm packages (including `@scope/name`). Checks never install packages or use the network; invalid names/managers are flagged by the validator.
- Missing tools/packages or version mismatches are reported per requirement in the environment popover (`满足` / `版本不符` / `缺失`; offline rows show `未连接实验机`).
- `platform` and `capabilities` (`tty`, `compile`, `debug`, `signals`) are diagnostic-only compatibility checks: the environment popover shows warning chips when a connected lab cannot satisfy them (offline shows `未连接实验机`). They never install anything or block tutorial use.
- Declare only tools/packages the tutorial actually uses.
- Python tutorials can select a Python environment discovered on the lab (system `python3`, active venv, conda, or Jupyter kernelspec) in the environment popover. The selected environment applies to commands, terminals, probes, and the notebook kernel (default `python3`); declare Python packages under `packages.python` for that environment and invoke `python3`/`python` normally instead of hardcoding an environment path or `conda run -n`. The player does not create environments or install packages. When packages are not guaranteed in default `python3`, tell the learner in `instructions.md` which kind of environment to select and make test failures suggest checking the selected environment.

## Step Fields

Required:

- `id`
- `title`
- `inherit_mode`
- `commands`

Optional:

- `needs_edit` (default true; set false for lecture/demo)
- `chain`
- `entry_file`
- `panels` (subset/replacement of package `default_panels` for this step)
- `notebook_file` (workspace-relative `.ipynb` path under `files/`, valid nbformat 4 JSON; requires the `notebook` panel)
- `live_state` (read-only state producer for the step preview: `{ "script": "steps/<id>/state/status.sh", "format": "json" }`, `{ "source": "workspace" }`, or `{ "source": "environment" }`; requires `web-preview`)

## `inherit_mode`

- `template`: use this step's own starter files.
- `previous_save`: inherit the previous save in the same chain. The copy is taken when this step becomes editable, which is after every previous tutorial step is complete.
- `overlay_template`: inherit previous save and add missing files from this step's template.

A locked step's read-only preview shows only this step's `files/` template. Keep `previous_save` templates aligned with the inherited baseline. For `overlay_template`, include only new files plus optionally placeholder copies of inherited files for a complete preview; overlay never overwrites existing learner files, so either explain the placeholders in `instructions.md` or explain that inherited files appear only after unlock.

Chain pitfall: for `previous_save` and `overlay_template`, the unlocked starter already contains the previous step's saved (possibly solved) files. Design the `test` command so the starter still fails and the check verifies this step's new requirement (new function/file/call/behavior), not just an output that the previous solution already produces.

## Solution Files

A step's `solution/` directory is applied by **replacing the whole workspace**: the player clears the active step files and writes the contents of `solution/`. It is not an overlay or diff.

- Include every workspace file needed after "show answer": unchanged helper files such as data files, headers, assets, configuration, and inherited files needed by chained steps.
- `solution/` should mirror the complete post-answer workspace, not just edited files. Do not put package-only static preview assets in `solution/` or `files/`.
- Read-only lecture steps may omit `solution/`; editable exercises with a `test` command should provide one and be verified by running `test` both on the starter (must fail) and after applying `solution/` (must pass).

## Notebook Steps

A notebook step sets `"notebook_file": "analysis.ipynb"` and includes `files/analysis.ipynb` (nbformat 4 JSON, at most 500 cells of type `code` / `markdown` / `raw`). Declare `notebook` in `default_panels` or step `panels`; `["tutorial", "notebook"]` is the usual layout and hides editor/terminal. The notebook panel is hidden on steps without `notebook_file`, and `.ipynb` files do not open as editor tabs.

Writable steps support editing cells (code/Markdown/raw), add/move/delete/type conversion, save/reload, external-change sync/conflict resolution, and interactive execution on a standard Jupyter kernel (`ipykernel` + `jupyter_client` on the lab, using the tutorial's selected Python environment or default `python3`): run one code cell or all code cells, streaming output, interrupt, and restart. Results render as `stream`, `error`, `execute_result`, or `display_data` (`text/plain`, sanitized `text/html`, PNG/JPEG/GIF/WebP base64, SVG data URI), write back to the cell's `outputs`/`execution_count`, and auto-save through the normal save path. Caps: 256 KiB per text output, 1 MiB total per job/render, 1.5 MiB per image; unsupported output types show a notice. Large outputs scroll within the output area, and `Ctrl/Cmd+Enter` runs the focused code cell. Editing locks while the kernel is busy. Read-only/lecture/offline steps show static cells with only reload and no kernel controls. Declare the kernel dependencies in `runtime_requirements.packages.python` (for example `"ipykernel": "", "jupyter_client": "", "numpy": ">=1.24"`). Kernel state is per step and is discarded on step switch/reset/solution, environment switch, or disconnect; saving the plain UTF-8 `.ipynb` does not persist memory, and cells are not answer storage. Put reference answers in `solution/`, not notebook cells, and avoid duplicating the same narrative in `instructions.md` and notebook markdown cells. Normal `commands[]` scripts remain valid for batch runs and hidden checks (for example `jupyter nbconvert --execute --to notebook --inplace`); steps with `notebook_file` and no commands do not trigger the `no commands declared` warning. `outputs` and `execution_count` stay in saves/`.mlab-save` but are ignored by test hashes, package digests, and `.mlab` archive digests. Jobs run in a FIFO queue, interrupt raises `KeyboardInterrupt` and drops queued jobs, and restart cancels the active job and resets execution counts. Widgets, completions/help, debugger, collaboration, arbitrary JS output, embedded JupyterLab, and browser-side Pyodide are out of scope.

## Commands

Example:

```json
{
  "id": "run",
  "type": "run",
  "label": "Run",
  "script": "steps/01-example/commands/run.sh",
  "terminal": "interactive",
  "timeout_sec": 10
}
```

Valid command types:

- `setup`
- `run`
- `test`
- `check`
- `preview`
- `cleanup`

Valid terminal modes:

- `interactive`: dedicated command PTY; ends when the process exits
- `captured`: test/check/other captured output opens in the docked 检查结果 panel below the editor

Script paths must be relative to the tutorial root and must not escape the package directory.

`test`/`check` scripts must exit non-zero on failure. If a test spawns a server or child process, terminate and wait for it before exiting so the failure exit code is reliably delivered. Give tests enough `timeout_sec` for their own readiness timeout and print an actionable FAIL reason. Interactive preview servers run in the foreground, print `MULTILAB_PREVIEW_URL=http://127.0.0.1:<port>/` on its own line, and exit cleanly on interrupt/SIGTERM.

Run commands that execute C/C++ or other compiled programs should reference workspace files with absolute workspace paths, for example `gcc /home/student/workspace/main.c -o /tmp/a.out -Wall && /tmp/a.out`. Test commands may use relative paths because they execute with cwd `/home/student/workspace`. Put compiled binaries in `/tmp` or `build/` to keep the workspace source-focused, or in the workspace when learners should see artifacts; build artifacts such as `a.out` are ignored when tracking learner edits. If `instructions.md` references a built artifact, use the exact same path as the run/test scripts, and do not mention player-internal script paths in instructions. The interactive command PTY ends when the process exits, so a finite compile/run does not need Ctrl+C; keep stdin-holding programs (gdb, servers, REPLs) only when the step is actually interactive.

## Persistent Data

Commands, terminals, probes, and notebook kernels receive `MULTILAB_DATA_DIR`, a persistent per-tutorial directory on the connected lab: `~/.multilab/data/<tutorial-id>` locally or `<remoteHome>/.multilab/data/<tutorial-id>` over SSH. Most tutorials should not use it; keep fixtures in `files/`/`solution/` and temporary/build output in `/tmp` or the workspace. Use it only when data must outlive the current workspace or be reused across steps/runs (multi-GB datasets, checkpoints, metrics, caches).

The player exposes the directory path for the active tutorial and never clears or packs it on step switches, reset/solution, preview runs, progress clearing, reconnects, or restarts; it is outside step saves, `.mlab-save`, package digests, and `.mlab` archives, and clearing progress or removing a package does not delete it. The player does not create the directory ahead of time, so a tutorial that never uses `$MULTILAB_DATA_DIR` leaves nothing on the lab; scripts that write there must run `mkdir -p "$MULTILAB_DATA_DIR"` first. It is mutable, user-writable shared state across all steps, every run, and same-id package versions; the player does not enforce idempotence, locking, quotas, or backups. Scripts using it must tolerate repeated runs and stale/partial files (checksum/skip downloads, atomic temp+rename checkpoints, resume, clean/version old formats). Keep packages small with download links, checksums, and idempotent download scripts; for long-running training, tell learners to save checkpoints and metrics periodically under `$MULTILAB_DATA_DIR`, how to resume, and how to delete the directory manually (for example `rm -rf "$MULTILAB_DATA_DIR"`).

Work in scripts should use `$MULTILAB_DATA_DIR` instead of a hardcoded path, and store datasets, checkpoints, metrics, logs, and caches there rather than in the tutorial package (`files/`, `solution/`, `preview/`), the workspace, or `$MULTILAB_PREVIEW_DIR` (cleared before every preview run). `test` commands can verify artifacts/metrics there, and captured `preview` commands can read them and render reports into `$MULTILAB_PREVIEW_DIR`.

## Preview

A step can include static preview resources under `steps/<id>/preview/`:

```text
steps/<id>/preview/
  index.html
  app.js
  style.css
```

`index.html` is required when `preview/` exists. The player loads it automatically on step enter (or when the Preview button reloads the page) in a sandboxed `web-preview` iframe (no same-origin access to the player) and provides live `--ml-*` theme variables. Relative CSS/JS/image/font/JSON paths inside `preview/`, `<script type="module">` imports, and relative `fetch()` work. Allowed types: `html`, `htm`, `css`, `js`, `mjs`, `json`, `svg`, `png`, `jpg`, `jpeg`, `gif`, `webp`, `bmp`, `ico`, `woff`, `woff2`, `ttf`, `wasm`; max 10 MB per file; paths must stay inside `preview/`. This directory is for package-served preview resources only: do not put it under `files/` or `solution/`, and put JSON/images fetched by captured HTML here as well. Split components into multiple JS/CSS/JSON files as needed. Put walkthrough controls inside the page; the player has no host stepper or navigation messages. Author the page for a user-resizable pane: the layout should stay usable at narrow/short sizes; when the preview pane is enlarged to full screen, the whole page should fit without vertical scrolling; and a wider preview should reveal more content or usable workspace instead of only scaling everything up, with diagrams and waveforms kept from growing without bound and pushing core content off screen.

Preview page fit outcomes to verify by dragging the preview splitter through narrow/short, full-screen, and wide/tall states in both themes:

- Keep essential controls, the main interactive visual, and the live result reachable, with nothing clipped or overflowing horizontally.
- Fit at full-screen without vertical scrolling; smaller panes may scroll as needed.
- Let the page get better as the pane grows (for example side-by-side sections, extra columns, or more readable views), not merely scale everything up.
- Keep charts and waveforms readable without growing without bound as the pane widens, and do not let long visuals push core controls or results out of reach.
- Use extra width for tables, card lists, and readouts instead of one permanent tall column; genuinely wide tables may scroll within their own area.
- Keep the first view focused: the preview complements the tutorial panel, so avoid duplicating long prose; secondary detail may be compact or progressively disclosed while the default view still fits at full screen.
- Follow the player theme in both light and dark modes.

A `preview` command with `terminal: "captured"` can instead print:

- `MULTILAB_PREVIEW_HTML` followed by a self-contained HTML document (sandboxed iframe), or
- `MULTILAB_PREVIEW_URL=http://...` for a lab-side dev server, or
- generate a multi-file preview page in the temporary directory exposed as `MULTILAB_PREVIEW_DIR`: write `index.html` as the entry plus relative assets inside that directory. The directory is outside the learner workspace, cleared before each preview command run, not part of saves/archives/package digests, and served read-only only for the current preview. Same allowed types and 10 MB per-file limit as static preview; reference only files inside this directory, and do not add a manifest `preview_dir` field. It requires an explicit Preview click (no auto-run on step enter). Interactive preview commands do not produce generated-preview results.

An interactive `preview` command (`terminal: "interactive"`) can also provide a live preview: start a foreground server and print `MULTILAB_PREVIEW_URL=http://127.0.0.1:<port>/...` on its own line (for example with `echo`). The player detects the line while the command runs and updates the preview iframe. Loopback hosts (`127.0.0.1`, `localhost`, `0.0.0.0`, `::1`, `::`) are made reachable automatically over SSH and simulated SSH; local labs load the URL directly. Only `http`/`https` URLs without embedded credentials are accepted; non-loopback URLs load as-is and must be browser-reachable. The preview stops when the command exits or is interrupted, or when the step loads/resets/changes, the environment switches, or the connection closes. This is the same `preview` command interface: no new manifest fields, command types, or port-selection UI.

A declared preview command takes precedence over the static `preview/` page on Preview button clicks and does not auto-run on step enter; the static `preview/` page still auto-loads on step enter even when a preview command is declared. The Preview button is shown whenever either source exists, running the command or reloading the static page. Captured HTML can use relative assets from the step's `preview/` directory; live URL output is left untouched. A step may have both `preview/` and a preview command; the validator's precedence warning is informational (remove one of the two if the combination is not intentional). Precedence for captured preview output is `MULTILAB_PREVIEW_HTML` / `MULTILAB_PREVIEW_URL`, then a generated directory containing `index.html`, then plain text; the static page is used only when no command preview result is rendered. Prefer static `preview/` HTML for algorithm visualizations and lecture pages that do not depend on learner files (split CSS, ES modules, and fetched JSON as needed); use captured HTML or a generated preview directory when the page must be generated from a lab run; use a live URL (captured or interactive) for a student React/Vite app.

Captured and static HTML previews receive `--ml-*` CSS variables from the player (`--ml-bg`, `--ml-surface`, `--ml-surface-2`, `--ml-border`, `--ml-text`, `--ml-text-dim`, `--ml-accent`, `--ml-accent-hover`, `--ml-success`, `--ml-success-soft`, `--ml-error`, `--ml-warn`, `--ml-info`, `--ml-font-ui`, `--ml-font-mono`, `--ml-radius`) so embedded visualizations can follow the player light/dark theme. Use dark fallbacks such as `var(--ml-bg, #1b1b1d)`.

Live URL previews load in a cross-origin iframe and follow the player theme only if the page opts in: use the `--ml-*` variables with fallbacks and listen for the player's theme message (`{ type: "multilab:preview-theme", css: "..." }`), writing `data.css` into a `<style id="multilab-preview-theme">` element (create it when missing). Pages that do not listen keep their own styling and do not error. For example:

```html
<script>
window.addEventListener('message', function (event) {
  var data = event.data;
  if (!data || data.type !== 'multilab:preview-theme' || typeof data.css !== 'string') return;
  var style = document.getElementById('multilab-preview-theme');
  if (!style) {
    style = document.createElement('style');
    style.id = 'multilab-preview-theme';
    (document.head || document.documentElement).appendChild(style);
  }
  style.textContent = data.css;
});
</script>
```

## Live State

A step may opt into a read-only live state producer for its preview page:

```json
{ "live_state": { "script": "steps/01-example/state/status.sh" } }
{ "live_state": { "script": "steps/01-example/state/status.sh", "format": "text" } }
{ "live_state": { "source": "workspace" } }
{ "live_state": { "source": "environment" } }
```

- Only `source`, `script`, and `format` are allowed. `source` defaults to `script`; valid values are `script`, `workspace`, and `environment`.
- `script` is required for `source: "script"`: a non-empty package-relative path to an existing file inside the package (at most 8 segments, no `..`, no absolute paths). `format` is only allowed for `source: "script"`, defaults to `json`, and may be `json` or `text`. Built-in sources reject `script` and `format`. Unknown fields (including `timeout_sec`/`debounce_ms`) fail manifest validation with `invalid_manifest`.
- The step's effective panels must include `web-preview`; the validator warns otherwise.
- `script` probes run read-only through the connected lab runtime with the workspace as `cwd`: fixed 5s timeout, 32 KiB stdout cap, 200ms debounce/coalesce window. `format: "json"` must print one JSON object (arrays/`null`/primitives are rejected); `format: "text"` returns trimmed stdout up to 4096 characters. Scripts must not modify workspace files, activate the workspace, start servers, or write to `$MULTILAB_PREVIEW_DIR`; the player handles activation. A step that declares `live_state` without a preview command shows the preview placeholder on enter and loads/refreshes its preview on the Preview button (pending editor edits are silently saved first so the probe reads the current workspace); on copy strategies (SSH/simulated SSH) background probes require an already-active workspace, while the explicit preview refresh lazily activates the active step workspace before running. Failures publish `ok: false` with a bounded error instead of throwing.
- `source: "workspace"` returns `{ file_count, directory_count, total_bytes, entries, truncated }`; entries are sorted `{ path, type: "file", size }` or `{ path, type: "dir" }`, capped at 200 entries and depth 6, symlinks skipped. Host-local steps read the effective save/template directory without activating the workspace; copy strategies read the active workspace.
- `source: "environment"` returns `{ provider, selected_environment, session_ready, platform, ready, status, issues, checks, package_checks, uses_python, python_environment }` from the existing environment probe. Offline still succeeds with `status: "offline"`, `issues: [{ "code": "offline" }]`, `checks: []`, `platform: null`.
- Probes are triggered by step load, command finish, terminal command completion, workspace changes (including save/reset/solution), runtime session changes, and explicit refresh; pending probes are cancelled by command start, skipped while a command is active, deduplicated by scope/state, and dropped for stale tutorial/step/generation.
- Results are published as `live_state.changed` events with `{ ok, source, state, format, reason, error, exitCode, durationMs }`; the preview snapshot carries the latest as `liveState` with `seq` and `at` added.

Preview bridge (static preview pages, generated preview directories, and captured HTML previews only; live URL frames do not get it):

- `window.MultiLabPreview.getSnapshot()` returns `{ version, channel, scope, at, step, progress, commandBusy, command, workspace, terminal, runtime, liveState, lastSeq }`; it never exposes raw runtime handles.
- `window.MultiLabPreview.getEvents()` returns the recent scoped event envelopes (up to 200).
- `window.MultiLabPreview.refresh()` is the only allowlisted request action (unknown actions reject with `request_not_allowed`) and resolves with the updated snapshot. It triggers a fresh probe only; it never executes arbitrary commands.
- Listen on `window` for `multilab-preview-snapshot` (`event.detail` is the snapshot) and `multilab-preview-event` (`event.detail` is the event envelope). Deliveries are buffered until `DOMContentLoaded`.

```js
window.addEventListener('multilab-preview-snapshot', function (event) {
  var live = event.detail && event.detail.liveState;
  document.getElementById('live-state').textContent =
    live && live.ok ? JSON.stringify(live.state) : 'No live state';
});

window.addEventListener('multilab-preview-event', function (event) {
  if (event.detail && event.detail.type === 'live_state.changed') {
    document.getElementById('live-state').textContent =
      JSON.stringify(window.MultiLabPreview.getSnapshot().liveState.state);
  }
});
```

This example assumes the step also has a preview (static, generated, or captured HTML) that reads the published state; keep the script read-only and independent of workspace activation.

Example read-only `steps/<id>/state/status.sh` (JSON format):

```bash
#!/bin/bash
set -u
header=0
grep -q '#include "greet.h"' hello.c 2>/dev/null && header=1
call=0
grep -q 'greet("C Lab")' hello.c 2>/dev/null && call=1
printf '{"header":%s,"call":%s}\n' "$header" "$call"
```

## Example Manifest

```json
{
  "schema_version": 1,
  "id": "my-c-lab",
  "version": "1.0.0",
  "title": "My C Lab",
  "description": "Compile and run a C program.",
  "language": "c",
  "runtime_requirements": {
    "platform": "linux",
    "commands": {
      "gcc": ">=13",
      "bash": ">=5"
    },
    "packages": {
      "python": { "numpy": ">=1.20" }
    },
    "capabilities": ["tty", "compile"]
  },
  "steps": [
    {
      "id": "01-hello",
      "title": "Hello World",
      "inherit_mode": "template",
      "entry_file": "hello.c",
      "commands": [
        {
          "id": "run",
          "type": "run",
          "label": "Run",
          "script": "steps/01-hello/commands/run.sh",
          "terminal": "interactive",
          "timeout_sec": 10
        },
        {
          "id": "test",
          "type": "test",
          "label": "Check",
          "script": "steps/01-hello/commands/test.sh",
          "terminal": "captured",
          "timeout_sec": 10
        }
      ]
    }
  ]
}
```

## Markdown And Assets

`instructions.md` is GFM Markdown. The player sanitizes HTML, makes fenced code copyable, and loads images from the package:

- `![alt](assets/overview.png)` resolves at the package root, or `![alt](diagram.png)` next to the step. Use images only for content that genuinely must be an image (screenshots, photos, external figures); do not export flowcharts or simple diagrams as SVG/PNG when HTML can express them, because embedded SVG images do not inherit the player theme/CSS variables. Build static diagrams with HTML helpers such as `md-card-grid`, `md-card`, and `md-table`; use inline `<svg>` in preview pages only when needed.
- Allowed image types: png, jpeg, gif, webp, bmp, svg. Package SVG files are shown as images; inline `<svg>` HTML in Markdown is stripped.
- Remote `http(s)` images are not loaded.
- Restricted static HTML is allowed through the sanitizer; scripts, iframes, forms, buttons, inline SVG, inline styles, and event-handler attributes are stripped. `class` attributes are kept for built-in layout helpers (`md-card-grid`, `md-card`, `md-card-head`, `md-kicker`, `md-tags`, `md-tag`, `md-callout`, `md-table`). Do not put interactive scripts in `instructions.md`; use the preview column.
- Tag shell examples as `bash` so they are copyable command fences. The player does not display the language name.

## Validation

```bash
python3 scripts/validate_tutorial.py <tutorial-dir>
```

Static validation checks structure, manifests, scripts, preview assets, notebooks, `live_state` declarations (known fields, valid source, existing package-relative script, valid format, and a warning when a step declares `live_state` without `web-preview`), and `solution/` completeness hints, but it cannot execute commands. Before delivering, verify the real flow: each exercise's starter `test` fails, applying `solution/` makes it pass, interactive commands and previews produce the expected output, live state renders in the preview and updates after refresh/workspace changes, and chain steps still fail on their starter after previous solutions are applied.
