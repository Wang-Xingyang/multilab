# MultiLab Test And Acceptance Tutorials

This directory holds the shared test/acceptance tutorials for MultiLab. They are kept in sync with the current player contract and are used both by the automated suites and by manual acceptance; when a player feature or the tutorial format changes, update these tutorials together with the tests and docs. The player repository has no top-level `tutorials/` directory, and these tutorials are deliberately topic-agnostic fixtures rather than learner-facing course content.

Each tutorial is a directory with a current `multilab.json` manifest, `steps/<id>/instructions.md`, `steps/<id>/files/`, optional `solution/`, `commands/`, and optional `preview/` pages.

| Tutorial | Coverage points |
| --- | --- |
| `c-debug-lab` | C compile/run/check, function refactor, `previous_save`, `overlay_template` multi-file project, gdb debugging, static preview page, plain-text captured preview, check-result panel, test-only step with no run command, show answer/reset, step inheritance. |
| `python-data-lab` | Python environment selection (conda/venv/system/kernelspec selector), `packages.python` dependency probing, commands using the selected interpreter, `overlay_template`, generated preview sidecar (`MULTILAB_PREVIEW_DIR`: HTML/CSS/JS/JSON/PNG multi-file assets and light/dark theme). |
| `web-preview-lab` | Four preview shapes: packaged static preview, generated multi-file sidecar, interactive dev-server live preview (`MULTILAB_PREVIEW_URL`, automatic SSH/simulated-SSH forwarding), captured HTML (`MULTILAB_PREVIEW_HTML` with static-directory `<base>` injection); also covers Node/JS tool probing and terminal interruption. |
| `notebook-workbench-lab` | Notebook panel: read-only rich outputs (Markdown/raw, stream, text/plain, sanitized HTML, PNG, errors, long-output scrolling), editable cells, run all, streaming output, interrupt, kernel restart, save/reload, mixed panel topology, and file tree. |
| `diagnostics-lab` | Environment diagnostics demo: intentionally unmet platform/version/tool/package requirements, verifying the red environment button, not-ready badge, reason tooltip, `满足`/`版本不符`/`缺失` rows, platform/capability warnings, Python environment switching affecting package probes, and offline state. |
| `trace-stress-lab` | Random-operation trace pressure fixture: lecture with static preview, multi-file Python edit/check/run, `previous_save` with generated sidecar preview, mixed five-panel notebook step, script-driven `live_state` probe rendered by an auto-updating static preview, and cross-chain `overlay_template` review step; all step access states and panel layouts appear in one tutorial. |

## Quick start

The dev server defaults to the bundled `builtin-tutorials/` directory. To open these acceptance tutorials in the player manually, point `TUTORIALS_DIR` at this directory (relative paths resolve from `server/`):

```bash
cd server
TUTORIALS_DIR=../tests/fixtures/tutorials npm start
```

The automated suites configure `TUTORIALS_DIR` themselves and also generate minimal `zz-*` tutorials at runtime for focused cases.

Then open the player and pick a tutorial from the picker. For `python-data-lab` and `notebook-workbench-lab`, open the environment popover and select an existing Python environment that has the declared packages (for example a prepared conda environment); the player never installs packages or creates environments.

## Validate

```bash
for d in tests/fixtures/tutorials/*/; do
  python3 docs/multilab-tutorial-skill/scripts/validate_tutorial.py "$d"
done
```

## Notes

- Use 教程面板 / 编辑面板 / 预览面板 / 终端面板 / 笔记本面板 and 步骤 / 存档 / 进度 terminology in Chinese tutorial text (see `docs/terminology.md`).
- Do not add `tutorial.json`.
- Scripts use `/home/student/workspace` for interactive run/preview commands and relative paths for captured test commands (which execute with the workspace as cwd).
- Generated preview output belongs in `MULTILAB_PREVIEW_DIR`; it is an ephemeral sidecar outside the workspace and is regenerated on Preview clicks.
- Notebook exercises keep reference answers in `solution/`, not in learner-facing notebook cells.
