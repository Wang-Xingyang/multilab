# 只读笔记本与保存输出

这一步是讲解步骤，只有教程面板和笔记本面板。笔记本文件是 `tour.ipynb`，以 nbformat 4 JSON 保存；播放器只渲染保存下来的内容，不启动内核。

请检查这些内容：

- **Markdown 单元格**：按 Markdown 渲染；**Raw 单元格**：保留原始文本，不按 Markdown 渲染；
- **文本输出**：`stream` 和 `execute_result` 的 `text/plain`；
- **富文本输出**：`text/html` 经过白名单清洗后显示表格；
- **图像输出**：`image/png` 以 base64 保存并显示柱状图；
- **错误输出**：错误名称、消息和 traceback；
- **长文本输出**：放在固定高度的滚动区域内，不会把整页撑开。

只读步骤的工具栏只有重新加载，没有运行、中断、重启内核和单元格编辑按钮。下一步会进入可编辑的 `analysis.ipynb`；记得先在环境浮层选择带有 `ipykernel`、`jupyter_client` 和 `numpy` 的 Python 环境，否则内核无法启动。
