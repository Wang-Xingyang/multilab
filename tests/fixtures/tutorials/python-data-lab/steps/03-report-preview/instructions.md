# 生成多文件图表预览

这一步使用 `overlay_template` 新增 `report.py`；上一步保存的 `scores.py` 和 `data/scores.csv` 会保留下来。在锁定预览中只会看到新增的 `report.py`，解锁后父目录的数据文件也会出现在文件树里。

`report.py` 会读取 `data/scores.csv`，用 matplotlib 画一张 PNG 柱状图，并在播放器提供的侧目录里生成一个多文件预览页：

- `index.html`：入口页面，引用相对路径的 `style.css`、`app.js` 和 `scores.png`；
- `style.css`：使用 `--ml-*` 主题变量，跟随播放器明暗主题；
- `app.js`：用 `fetch("data.json")` 读取统计数据并渲染摘要；
- `data.json`：平均分、最高分、最低分和每条记录；
- `scores.png`：由 matplotlib（`Agg` 后端）生成的图表图片。

`MULTILAB_PREVIEW_DIR` 是播放器在运行 `preview` 命令时注入的临时侧目录路径，不属于工作区存档；每次点击 **预览** 前它会清空，切换步骤、重连或重启后需要重新生成。请补全 `report.py` 中的 TODO，然后：

1. 点 **检查**：在临时目录里运行 `report.py` 并验证五个产物；
2. 点 **预览**：生成并显示多文件预览页，可以拖动预览面板观察不同尺寸和明暗主题。

本步骤的预览命令是 `terminal: captured`，只会在点击 **预览** 时执行，不会自动运行。
