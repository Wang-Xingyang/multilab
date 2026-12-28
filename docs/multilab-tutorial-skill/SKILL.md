---
name: multilab-tutorial-skill
description: This skill should be used when creating, writing, converting, or adding a MultiLab tutorial package using the current multilab.json manifest format. It generates a tutorial directory containing multilab.json, step instructions, starter files, optional solution snapshots, optional static previews, and command scripts referenced by manifest commands.
---

# MultiLab Tutorial Generator

Generate a complete MultiLab tutorial directory using the current package standard. This skill is self-contained: follow this file, read `references/tutorial-format.md`, and use the bundled scripts and template; do not rely on other repository docs.

## Output Structure

```text
tutorials/<id>/
  multilab.json
  assets/
  steps/
    01-<slug>/
      instructions.md
      files/
        <starter workspace files>
        <optional>.ipynb    # step notebook_file (nbformat 4 JSON)
      solution/             # optional complete workspace snapshot for the answer
        <all files needed after "show answer"; see Solution Files>
      preview/              # optional static package preview page (not workspace files)
        index.html
        app.js
        style.css
      commands/
        run.sh
        test.sh
      state/                # optional read-only live state probe script(s)
        status.sh
```

`files/` is the learner's starter workspace. `solution/` is a complete workspace snapshot: applying the answer clears the workspace and writes `solution/`, so it must also contain unchanged helper files (data, headers, assets, configs, inherited files). `preview/` holds package-served static preview resources; it is not copied into the workspace as part of the starter or the answer. `state/` holds optional read-only live state scripts referenced by `live_state`.

`files/` and `solution/` may contain binary files (for example a prepared `.git` fixture, compiled assets, images, or archives): packages, saves, `.mlab`/`.mlab-save`, and lab workspaces preserve their raw bytes, and hashes cover those bytes. The browser editor/notebook panel only opens UTF-8 text files, and binary files are marked in file listings and skipped as editor tabs, so use lab commands to inspect or edit them; do not set a binary file as `entry_file` and keep binary fixtures small.

Command scripts may live directly under the step directory only when editing an existing tutorial that already does so. New tutorials should use `commands/`.

## Workflow

1. Identify the learning goal, target language, step count, whether terminal interaction is required, and whether any steps are notebook-centric (`.ipynb` with the `notebook` panel).
2. Read `references/tutorial-format.md` for the manifest, step, command, preview, live state, and notebook schema before writing files.
3. Design the step sequence before writing files. Decide which windows each step needs (`default_panels` plus optional per-step `panels`).
4. Choose `inherit_mode` for each step:
   - `template` for independent exercises.
   - `previous_save` for continuous projects. Keep the step's `files/` aligned with the expected inherited starting state; do not add extra starter code there that is not in the previous save.
   - `overlay_template` when a later project step adds new files. Put new files in `files/`; for inherited files either mention in `instructions.md` that the locked preview shows only new files and they appear after unlock, or add placeholder copies to `files/` so the preview shows the full file set. Overlay never overwrites existing learner files, so explain that placeholder copies are preview-only.
5. Write `multilab.json`, `instructions.md`, starter files, command scripts, and `solution/` for every exercise that offers an answer. `solution/` must contain every workspace file needed by the answer's tests/previews (including unchanged helper files and inherited files for chained steps), because applying the answer replaces the whole workspace.
6. Run static validation from the skill directory:

```bash
python3 scripts/validate_tutorial.py <tutorial-dir>
```

7. Fix all errors and review every warning before delivering. Run the Author Self-Check below against the real tutorial flow, not just static validation.

## Bundled Resources

Run the bundled scripts from the skill directory (`scripts/...`); pass tutorial directories as explicit paths.

- `references/tutorial-format.md`: full schema reference for manifest fields, step fields, `inherit_mode`, runtime requirements, commands, previews, live state bridge, notebooks, markdown/assets, and an example manifest. Read it whenever a detail in this file points there.
- `assets/tutorial-template/`: copyable starter tutorial:

```bash
cp -r assets/tutorial-template my-tutorial
```

  Then edit `multilab.json`, `steps/01-example/instructions.md`, `steps/01-example/files/main.c`, `steps/01-example/solution/main.c` (complete workspace snapshot), `steps/01-example/commands/run.sh`, `steps/01-example/commands/test.sh`, and optional `assets/*.svg`, `steps/01-example/preview/index.html`, or `steps/01-example/state/status.sh`.
- `scripts/validate_tutorial.py`: static validation of structure, manifests, scripts, previews, notebooks, `live_state`, and `solution/` completeness hints; it cannot execute commands.
- `scripts/pack_mlab.py <tutorial-dir> -o <out.mlab>`: validates the tutorial, requires a non-empty `version` in `multilab.json`, writes a `.mlab` ZIP with `multilab.json` at the root, and prints the package digest.
- `scripts/unpack_mlab.py <package.mlab> -o <new-dir>`: safely extracts package files into a new directory and validates the extracted tutorial before moving it into place.

## Author Self-Check

Static validation cannot run scripts or verify answers. Before delivering, run through the steps in order:

1. **Starter must fail**: for every editable exercise step with a `test` command, loading the starter (with the previous step's solved state if the step uses `previous_save` or `overlay_template`) and running `test` must fail with a readable message and a non-zero exit code.
2. **Solution must pass**: applying `solution/` and running `test` must pass. Verify the answer directory contains all unchanged helper files; `solution/` replaces the entire workspace rather than overlaying it.
3. **Chain inheritance**: with `previous_save`/`overlay_template`, remember the unlocked starter already contains the previous solved files. A later test must verify the new requirement (the new function/file/behavior) instead of only checking output the previous solution already produced.
4. **Commands and previews**: run every interactive `run`, every preview shape (static page, captured HTML, generated side directory, live URL), and check the actual output. Static preview pages and assets fetched by captured HTML belong under the step's `preview/`, not `files/`.
5. **Test script hygiene**: failure paths return non-zero and spawned servers or child processes are terminated and awaited before exit.
6. **Environment-dependent tutorials**: `instructions.md` tells the learner to choose a suitable Python environment in the environment popover, `runtime_requirements.packages` declares what that environment needs, and missing-package failures print an actionable hint instead of only a traceback.
7. **Persistent data**: `$MULTILAB_DATA_DIR` is used only when data must outlive the workspace or be reused across steps/runs; when used, scripts create it with `mkdir -p "$MULTILAB_DATA_DIR"` before writing, large datasets, checkpoints, and metrics are written there (not the workspace, package, or `$MULTILAB_PREVIEW_DIR`), scripts tolerate repeated runs/stale files idempotently, long-running work saves checkpoints periodically and can resume, and instructions state where data/checkpoints live and how to delete them manually.
8. **Live state**: for every step that declares `live_state`, confirm `web-preview` is in its effective panels, the preview page renders `snapshot.liveState` and updates on `multilab-preview-snapshot`/`live_state.changed`, `window.MultiLabPreview.refresh()` works, and any state script exits 0, prints one JSON object (or short text), is read-only, and does not depend on the workspace already being active.

## Solution Files

- `solution/` is optional for read-only lecture steps and expected for editable exercises that provide a "show answer" action.
- Applying the answer **replaces** the active workspace with the contents of `solution/`; it does not merge with the learner's files. Include every file the tests, preview commands, and later chained steps rely on, even if the learner does not edit it (for example `data/*.csv`, `include/*.h`, `src/*`, `package.json`, or notebooks).
- Never put package-only static preview resources in `solution/` or `files/`; they belong in the step's `preview/` directory.
- A multi-file exercise's `solution/` must mirror the complete post-answer workspace, and a chained step's `solution/` must include inherited files it still needs.

## Core Authoring Rules

- Follow the exact schema in `references/tutorial-format.md`. Required manifest fields are `schema_version`, `id`, `title`, `description`, `language`, `runtime_requirements`, and `steps`; `version` is optional while drafting but required (non-empty) before packing a `.mlab`. Each step requires `id`, `title`, `inherit_mode`, `needs_edit` (default true; false for lectures/demos), and `commands`; commands require `id`, `type`, `label`, `script`, `terminal`, and `timeout_sec`. Valid command types are `setup`, `run`, `test`, `check`, `preview`, and `cleanup`.
- Do not inline instructions, source files, or scripts in `multilab.json`; use real Markdown in `instructions.md` and real files under `files/`.
- Keep each step focused, add TODO markers where learners should edit, use semantic step ids such as `01-first-program`, avoid emoji and decorative Unicode, and prefer short instructions that fit the left panel.
- Use real Markdown images only for content that genuinely must be an image. Do not create SVG/PNG images for flowcharts, simple diagrams, icons, or decorations when HTML can express them: embedded SVG images do not inherit the player theme. Use the built-in HTML helpers (`md-card-grid`, `md-card`, `md-card-head`, `md-kicker`, `md-tags`, `md-tag`, `md-callout`, `md-table`) for static diagrams and cards; use preview pages for richer visuals. Never paste inline `<svg>` into Markdown HTML. Markdown HTML is sanitized (scripts, iframes, forms, buttons, inline SVG, inline styles, and event handlers are stripped), so keep tutorial Markdown static and use the preview column for interactive HTML. Tag copyable shell examples as `bash` fences.
- Declare `runtime_requirements` accurately as a probe checklist, never an installer: list only commands/packages the tutorial actually uses, with supported constraints (`>=`, `<=`, `==`/`=`, `>`, `<`). Include `ipykernel`/`jupyter_client` and imported Python packages under `packages.python` for notebook tutorials. For Python tutorials, invoke `python3`/`python` normally (do not hardcode an environment path or `conda run -n`) and tell learners in `instructions.md` to choose a suitable environment when packages are not guaranteed in default `python3`; make test failures suggest checking the selected Python environment.
- Declare `default_panels` as the windows the tutorial needs (`tutorial`, `editor`, `terminal`, `web-preview`, `notebook`). Do not declare `file-tree` or `test-results` (implicit editor accessories) or layout geometry. A per-step `panels` list replaces the default for that step; each list allows at most 8 valid panel entries. `language` is a non-empty highlighting hint; unknown ids warn and fall back to `plaintext`. Optional `locale` only affects the initial default tutorial choice.
- Use `terminal: "interactive"` for dedicated command PTYs, usually `run`; the PTY ends when the process exits, so a finite compile/run does not need Ctrl+C. Keep stdin-holding programs (gdb, servers, REPLs) only when the step is actually interactive. Use `terminal: "captured"` for `test`/`check`/generated preview commands; captured output appears in the docked 检查结果 panel and pass/fail is a toast, so do not rely on `echo PASS` in xterm.
- For C/C++ run commands, reference workspace files with absolute workspace paths (`gcc /home/student/workspace/main.c -o /tmp/a.out -Wall && /tmp/a.out`); test commands may use relative paths because they execute with cwd `/home/student/workspace`. Put binaries in `/tmp` or `build/` to keep the workspace source-focused, or in the workspace when learners should see artifacts; build artifacts such as `a.out` are ignored when tracking edits. If `instructions.md` references a built artifact, use the exact same path as the run/test scripts, and never mention player-internal script paths in instructions.
- `test`/`check` scripts must exit non-zero on failure and print an actionable reason; never print `FAIL` and exit 0 or hide failures behind a bare `echo`. Terminate and wait for any server or child process before exiting. Set `timeout_sec` comfortably above the script's own readiness timeout.
- Use `$MULTILAB_DATA_DIR` (persistent per-tutorial lab directory, exposed to commands, terminals, probes, and notebooks) only when data must outlive the workspace or be reused across steps/runs. It is mutable shared state across steps, runs, and same-id package versions, not cleared by step switches, resets, previews, progress clearing, or restarts, and not part of saves or packages; scripts must `mkdir -p "$MULTILAB_DATA_DIR"`, work idempotently/atomically (checksums, temp+rename, resume), keep the package to download links/checksums/scripts, and instructions must tell learners where data lives, how to resume, and how to delete it manually. Do not use it by default.
- Use the native `notebook` panel for `.ipynb`-centric steps with `"notebook_file"` pointing to a valid nbformat 4 file under `files/` (at most 500 cells) and `notebook` in the effective panels; usual layout is `["tutorial", "notebook"]`. Keep hidden checks in `commands/`, not notebook cells; put reference answers in `solution/`, not notebook cells; and do not rely on kernel memory across steps. See `references/tutorial-format.md` for execution, output, and save semantics.
- Choose a preview shape that matches the content: static `steps/<id>/preview/` page for visuals that do not depend on learner files; captured `MULTILAB_PREVIEW_HTML` for generated HTML; captured `MULTILAB_PREVIEW_DIR` sidecar for generated multi-file assets; live `MULTILAB_PREVIEW_URL` for a loopback dev server (interactive preview must stay in the foreground and exit cleanly on interrupt/SIGTERM). Static pages auto-load on step enter; preview commands run on Preview clicks. Keep preview pages fitting a user-resizable pane: usable at narrow/short sizes, no vertical scrolling at full screen, wider panes reveal more usable workspace rather than just scaling up, no unbounded diagrams, and both light/dark themes supported. See `references/tutorial-format.md` for precedence and theme-message details.
- Keep `live_state` declarations read-only and narrow: declare `web-preview` on every step that uses `live_state`, prefer `source: "workspace"` or `source: "environment"` for plain directory/environment state, and use a `script` only for tutorial-specific read-only state. State scripts print one JSON object (or short text), have no side effects, do not start servers, do not depend on workspace activation, and never add `timeout_sec`/`debounce_ms` fields. Preview pages read the bridge (`window.MultiLabPreview.getSnapshot()`/`refresh()` and `multilab-preview-snapshot`/`live_state.changed` events) only in static, generated, and captured HTML previews; live URL previews do not receive the bridge.
- Do not promise widgets, completions/help, debugger, collaboration, arbitrary JS output, embedded JupyterLab, or browser-side Pyodide. Do not duplicate the same narrative in both `instructions.md` and notebook markdown cells.
