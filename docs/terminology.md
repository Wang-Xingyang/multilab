# Product Terminology / 产品术语

This is the official naming reference for MultiLab documentation, learner-facing UI copy, and tutorial content. It is the only bilingual document in `docs/`; other formal documentation is written in English. The UI ships two copy catalogs, `client/js/locales/zh-Hans.js` and `client/js/locales/en.js`. Use the Chinese names in Chinese learner-facing text; the English/code names are the standard English UI terms, documentation terms, and code identifiers.

The player is a single interface, not a set of separate pages. Use **界面** or **播放器界面** for the whole screen, never **工作区**. Main work areas use **面板** (panel), and their collection is **面板区**; **工作区** is reserved for the lab workspace files in the connected lab. **页** is only used for the document inside the preview iframe (**预览页**) or an actual browser page.

## 界面区域 / Interface Regions

| Concept | 中文官方名 | English / code name | Notes |
| --- | --- | --- | --- |
| Player | 播放器 | player | The whole MultiLab app. |
| Player interface | 播放器界面 / 界面 | player interface | The whole screen shown by the player; never call it 工作区. |
| Top bar | 顶栏 | top bar | Brand, tutorial selector, progress/logs/environment popovers, theme toggle. |
| Panel area | 面板区 | panel area | The middle area between 顶栏 and 底栏 that holds the resizable 面板. |
| Tutorial panel | 教程面板 | tutorial panel (`tutorial`) | Left panel. Its rendered Markdown is **教程正文**; do not call the region 教程页, 教程区, or 教程栏. |
| Editor panel | 编辑面板 | editor column (`editor`) | Whole editor panel: file tabs, 编辑器, 文件树, 检查结果. Do not call it 编辑区 or 编辑栏. |
| Code editor | 编辑器 | editor / Monaco | Editing widget inside 编辑面板. |
| Preview panel | 预览面板 | preview column (`web-preview`) | Right observation panel. Do not call the panel 预览页, 预览区, or 预览栏. |
| Preview document | 预览页 | preview page/document | The HTML document rendered inside the preview iframe: a static `steps/<id>/preview/index.html` or captured HTML. |
| Terminal panel | 终端面板 | terminal panel (`terminal`) | Bottom panel. The running shell widget is **终端**. Panel header short label is `终端`. |
| Notebook panel | 笔记本面板 | notebook panel (`notebook`) | Optional work panel for steps with a `.ipynb` `notebook_file`; header label is `笔记本`. Shows editable cells, interactive run controls, kernel status, streaming outputs, and saved outputs. |
| Bottom bar | 底栏 | bottom bar / step bar | Previous/next, progress rail, and current-step command buttons. |
| File tree | 文件树 | file-tree | Implicit editor accessory inside 编辑面板, always available when 编辑面板 is shown; never declared in manifest panel lists. |
| Check results | 检查结果 | test-results | Implicit editor accessory docked inside 编辑面板, always available when 编辑面板 is shown; never declared in manifest panel lists. |
| Popover | 浮层 | popover | **进度浮层**, **日志浮层**, **环境浮层**. Do not call them 弹窗. |
| Dialog | 对话框 | dialog | Confirm dialogs such as reset, solution, and clear progress. |
| Tutorial picker | 教程选择器 | tutorial catalog / picker | Popover list for selecting, importing, and managing 教程包. |
| Panel layout button group | 面板布局按钮组 | panel toggle group (`#panel-toggles`) | Top-bar 80px-wide text-free, icon-free miniature topology map (blocks tuned to maximize the smallest edge, `title`/`aria-label` only) inside a button-like shell; click toggles a panel, the right-hand arrow or shell background opens the layout editor. |
| Panel layout editor | 面板布局编辑器 | panel topology editor popover | Single-phase header popover anchored below the toggle shell showing the equal-half slicing tree: lifting a panel reflows siblings immediately, dropping on a block edge re-cuts it, dropping outside restores; closes on Escape or outside click. |
| Slicing tree | 切片树（面板拓扑） | slicing tree / panel topology | Topology-only binary tree written as `(a | b)` (left/right) and `(a - b)` (top/bottom); proportions are stored separately. |
| Layout canvas | 画布 | layout canvas | Drag/drop area inside 面板布局编辑器; releasing the dragged panel outside it cancels the move. |
| File tab | 文件标签 | file tab (`tabs-bar`) | Tab strip at the top of 编辑面板; developer/test term, learner UI rarely names it. |
| Status card | 状态卡 | status card | Empty/error card shown inside a panel; developer/test term. |
| Notification toast | 提示 / 通知 | transient toast (`#toast`) | Bottom-right transient message pill; learner copy usually says 提示, dev UI says 通知. |

## 实验机与连接 / Lab Machine And Connection

| Concept | 中文官方名 | English / code name | Notes |
| --- | --- | --- | --- |
| Lab machine | 实验机 | lab machine / runtime provider | The machine that runs commands, terminal input, and notebooks. Use **实验机** in learner-facing copy; **运行时** and **provider** are developer terms for architecture docs and debug UI only. |
| Local lab machine | 本机实验机 / 本机 | local lab (Linux/WSL) | Runs on the same machine as the player. A WSL 实验机 is a **本机实验机** (Linux 本机), not a separate kind; do not call it WSL 实验机. |
| Remote lab machine | 远程实验机 | SSH lab | Connected over SSH. Call it **远程实验机** in learner-facing copy; SSH only describes the connection protocol, so do not write SSH 实验机. |
| Lab environment | 实验机环境 | lab environment | The connected lab's environment as a whole: connection, tools/packages, platform/capabilities, and Python 环境. The top-bar button and popover stay **环境** / **环境浮层**; tooltips may say 当前实验机环境不满足教程要求. |

## 教程内容与学习状态 / Tutorial Content And Learner State

| Concept | 中文官方名 | English / code name | Notes |
| --- | --- | --- | --- |
| Tutorial | 教程 | tutorial | Colloquial umbrella term for the learning content; the formal, spec-conformant form is **教程包** (a directory or `.mlab`). |
| Tutorial package | 教程包 | tutorial package (`.mlab` or development directory) | Contains `multilab.json` and steps. Avoid 课程包. |
| Tutorial package digest | 校验码 | digest | Content digest of a tutorial package. Use **校验码**, not 摘要. |
| Tutorial directory | 教程目录 / 自定义教程目录 | `TUTORIALS_DIR` | Directory whose subdirectories with `multilab.json` appear in the 教程选择器 without packaging. Defaults to `builtin-tutorials/` (内置教程目录); a user-supplied `TUTORIALS_DIR` is a **自定义教程目录**. Catalog group label is 教程目录中的教程包; avoid 工作目录 and 开发目录. |
| Step | 步骤 | step | A tutorial package is split into **步骤**. Use **第 N 步** for ordinals and **N / M 个步骤** for counts. Avoid 题 and bare 本步. |
| Step instructions | 步骤说明 | `instructions.md` | Rendered as **教程正文** in 教程面板. |
| Step template | 步骤模板 | `files/` template | Read-only or starting files for a step. |
| Reference solution | 参考答案 | `solution/` | The bottom-bar button is **解答** (verb); UI copy calls the thing **答案** (e.g. 使用答案, 已写入答案); avoid 看答案. |
| Static preview | 静态预览 | `steps/<id>/preview/` | Packaged HTML/CSS/JS/JSON preview; rendered in **预览面板** as **预览页**. |
| Dynamic generated preview | 动态生成预览 | captured/generated preview (`$MULTILAB_PREVIEW_DIR` or captured HTML) | HTML generated by a preview command and rendered in **预览面板** as **预览页**. |
| Live preview | 实时预览 | live preview (`MULTILAB_PREVIEW_URL`) | Lab-side preview URL rendered in **预览面板**. |
| Command script | 命令脚本 | `commands/` script | Declared in `multilab.json` `commands[]`. |
| Workspace | 工作区 / 实验机工作区 | workspace / lab workspace files | The current step's lab workspace files in the connected lab; not a UI panel and not 编辑区. |
| Step save | 步骤存档 / 存档 | save (step files under saves) | Saved files for one step. Use 存档, not 进度文件 or 存档文件. |
| Inherit mode | 步骤继承方式 | `inherit_mode` | How a step builds its 存档 when it becomes editable; values are 模板模式, 沿用存档模式, and 叠加模板模式. |
| Template mode | 模板模式 | `template` | Uses the step's own 步骤模板 (`files/`) as the initial 存档; edits from other steps are not inherited. |
| Previous-save mode | 沿用存档模式 | `previous_save` | Starts from the 存档 of the previous step in the same 继承链; requires `chain`. |
| Overlay-template mode | 叠加模板模式 | `overlay_template` | Starts from the previous step's 存档 and adds missing files from the step's 步骤模板 without overwriting existing files; requires `chain`. |
| Save chain | 继承链 | `chain` | Groups consecutive steps that pass a 存档 forward through 沿用存档模式 or 叠加模板模式. Steps without `chain` use 模板模式. |
| Progress | 进度 | progress (`save.json` metadata) | Visited/completed/test state and archive metadata. Progress is state, not a file. |
| Progress metadata | 进度元数据 | `save.json` | Machine-readable metadata file. Do not call it 进度文件. |
| Progress package | 进度包 | `.mlab-save` save bundle | Learner-facing export/import backup containing 进度 and all 步骤存档. Use 进度包 or `.mlab-save`, not 存档文件 or 进度文件. |
| Notebook cell | 单元格 | cell | Code, Markdown, or raw cell inside `.ipynb`; **代码单元格** / **Markdown 单元格** / **原始文本单元格**. |
| Notebook kernel | 内核 | kernel | The lab-side Python kernel process started through the standard Jupyter protocol (`ipykernel`/`jupyter_client`). Status copy uses `内核：空闲` / `内核：运行中` / `内核：启动中` / `内核：重启中` / `内核：已停止`. |
| Notebook output | 输出 | output | Cell outputs (`stream`, `error`, `execute_result`, `display_data`); saved outputs are retained in the `.ipynb` and rendered read-only when not running, while interactive runs stream live output. |
| Execution count | 执行计数 | execution count (`execution_count`) | The run number shown before a code cell; saved in the `.ipynb` and describes the order that produced the saved outputs. Counts stay visible after a kernel restart or step switch/return until a code cell runs in the fresh session, at which point all code-cell counts in that notebook are cleared and that first run gets count 1. |
| Python environment | Python 环境 | Python environment (`pythonEnv`) | A selectable interpreter on the connected lab: system `python3`, active venv, conda environment, or Jupyter kernelspec interpreter. The environment popover's `Python 环境` selector (hidden for tutorials without a Python requirement) lists `默认（实验机 PATH 中的 python3）`, `系统 Python`, `<name> (conda)`, `<name> (venv)`, and `<name> (内核)` entries with version and `无 ipykernel` when applicable, plus a line showing the fixed interpreter path or `未固定解释器：使用实验机 PATH 中的 python3`; the selection applies to commands, terminal, probes, and notebook kernel. |

## 操作与反馈 / Actions And Feedback

| Concept | 中文官方名 | English / code name | Notes |
| --- | --- | --- | --- |
| Run button | 运行 | run | Bottom-bar command button; runs the current step's run command. |
| Check button | 检查 | test | Bottom-bar command button; runs the step's 检查脚本 and docks output in 检查结果. |
| Preview button | 预览 | preview | Bottom-bar command button; runs the preview command or reloads the static preview. |
| Reset button | 重做 | reset | Bottom-bar command button; rebuilds the current step's 存档 from its 步骤模板. |
| Solution button | 解答 | solution | Bottom-bar command button (verb); the content is 答案 / 参考答案. |
| Interrupt button | 中断 | interrupt | Appears in the bottom bar while a command is running. |
| Save action | 保存 | save (Ctrl+S) | Editor save action, not a bottom-bar button. |
| Check script | 检查脚本 | test command script | Script behind the 检查 command; a kind of 命令脚本. |

## Writing Rules

- Use **面板** for the main work areas: 教程面板, 编辑面板, 预览面板, 终端面板, 笔记本面板. Their collection is **面板区**; 顶栏 and 底栏 remain bars.
- Use **面板布局编辑器** for the overlay and **切片树（面板拓扑）** for the editable topology; the top-bar **面板布局按钮组** is a mini-map of the same tree, not a separate layout model.
- Use **步骤** as the noun; write **第 N 步** for ordinals and **N / M 个步骤** for counts. Do not call a step 题.
- Use **预览面板** for the UI panel and **预览页** for the HTML document inside it. Use **静态预览**, **动态生成预览**, and **实时预览** for the three preview modes.
- Use **单元格** for notebook cells and **内核** for the notebook kernel; notebook outputs are **输出** (saved outputs render read-only, interactive runs stream live output).
- In learner-facing UI copy, call a notebook a **笔记本** (and the panel **笔记本面板**), not English `Notebook`; keep `Notebook` only for code identifiers and file formats such as `.ipynb`.
- Use **Python 环境** for the selectable interpreter/environment in the environment popover (系统 Python, conda, venv, or kernelspec); keep **内核** for the notebook kernel process, and do not call a Python environment a 内核 unless referring to a kernelspec entry.
- Use **存档** for saved step files, **进度** for completion/visited state, and **进度包** for `.mlab-save`.
- In learner-facing text, use **步骤模板** for the `files/` template and **模板模式**、**沿用存档模式**、**叠加模板模式** for `template`、`previous_save`、`overlay_template`; do not expose the literal `files/`, `solution/`, or raw `inherit_mode` values.
- Use **工作区** or **实验机工作区** only for the live lab filesystem, never for the editor panel or the whole player screen; use **播放器界面** or **界面** for the whole screen.
- Use **实验机** in learner-facing copy; **本机实验机** / **本机** for the local Linux/WSL lab and **远程实验机** for an SSH lab. Do not write SSH 实验机 or WSL 实验机, and keep **运行时** for development docs and debug UI only.
- Use **校验码** for a tutorial package digest, never 摘要.
- Use **教程目录** / **自定义教程目录** for `TUTORIALS_DIR` and **教程目录中的教程包** for its catalog group; avoid 工作目录 and 开发目录.
- The bottom-bar solution button is **解答**; UI copy refers to the content as **答案** (full term **参考答案**). Avoid 看答案.
- Panel header labels (`预览`, `文件`, `终端`, `笔记本`) are short UI labels; formal documentation names are 预览面板, 文件树, 终端面板, 笔记本面板.

### English Copy Conventions

- Use sentence case in learner-facing English copy. Write `notebook` lowercase in running text (e.g. "This step has no notebook."); capitalize it only at sentence start or as a short panel label (`Notebook`).
- Standard English terms match the table above: `lab machine`, `local lab machine`, `remote lab machine`, `tutorial package`, `tutorial directory`, `step`, `saved state`, `progress`, `progress archive` (`.mlab-save`), `check`, `redo`, `solution`, `workspace`, `preview panel`, `preview page`, `notebook panel`, `kernel`, `Python environment`.
- Use `SSH` only for the connection protocol; do not write `SSH lab machine`. Write `local lab machine` or `remote lab machine` as appropriate, and `lab machine` for the general concept.
