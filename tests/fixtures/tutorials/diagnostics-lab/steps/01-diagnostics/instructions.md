# 读懂环境浮层与未满足要求

本教程是**诊断演示**，故意在 `multilab.json` 中声明了当前实验机不满足的要求，用来观察播放器的诊断展示；它没有需要运行的命令，不需要修复这些要求。

<div class="md-callout">
<strong>预期状态（在本机 Linux 实验机上）</strong>
<span>顶栏环境按钮变红，状态为 blocked，悬停提示会列出未满足项；环境浮层顶部显示“未就绪”，运行要求中平台不匹配、gdb 版本不符、ffmpeg 缺失，以及包 python:matplotlib、npm:mlab-missing-package 缺失。</span>
</div>

请逐项检查：

- **满足项**：`gcc`、`java`（使用 `-version` 探测）、`perl`（使用 `-v` 自定义解析）、`bash` 应显示满足；`npm:playwright` 也应显示满足；
- **版本不符**：`gdb >=99` 应显示当前版本与“版本不符”；
- **缺失**：`ffmpeg >=6` 与 npm 包 `mlab-missing-package` 应显示“缺失”；
- **平台与能力**：`platform: darwin` 与 Linux 实际平台不匹配，应在“平台与能力”中显示“不匹配”；`tty`、`compile`、`debug`、`signals` 显示满足；
- **Python 环境切换**：打开环境浮层，在 **Python 环境** 下拉框从默认 `python3` 切换到已安装 matplotlib 的 conda 环境（例如一个装有 matplotlib 的 conda 环境），观察 `python:matplotlib` 这一行由“缺失”变为“满足”；再切回默认环境恢复缺失。
- **离线状态**：断开实验机后，环境浮层应显示离线只读状态，运行要求各行显示“未连接实验机”，且不能渲染 Python 环境下拉框。

预览页给出了三种状态下的诊断字段示意，可以切换查看读法。
