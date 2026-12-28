# 捕获 HTML 报告与静态资源基址

这一步同时带有包内静态页面 `preview/` 和一个 `terminal: captured` 的 `preview` 命令：

- 进入步骤时会自动加载静态页 `preview/index.html`（提示你点击预览）；
- 点击底栏 **预览** 后，命令输出优先于静态页：`render.mjs` 打印 `MULTILAB_PREVIEW_HTML`，随后输出一份由 `data/events.json` 生成的 HTML 报告。

请补全 `render.mjs`：

1. 读取 `data/events.json`；
2. 生成包含标题、摘要卡片和事件表格的 HTML 字符串；
3. 先输出一行 `MULTILAB_PREVIEW_HTML`，紧接着输出 HTML 文档。

小练习：报告 HTML 不要写 `<base>`，但在脚本里用相对路径 `fetch("theme-demo.json")` 读取静态预览目录里的 JSON 并更新页面上的 `#theme-demo`。因为本步骤有 `preview/` 目录，播放器会给捕获 HTML 注入指向该静态目录的 `<base>`，相对路径资源因此可以正常加载。请对照页面顶部主题变量，确认报告能跟随播放器的明暗主题。
