# 实时预览：本地开发服务器

这一步的 `preview` 命令是 `terminal: "interactive"`。点击底栏 **预览** 后，播放器会把 `server.js` 放进终端面板运行，并监听输出里的 `MULTILAB_PREVIEW_URL=http://...`：

- 在**本机**实验机上，预览面板直接加载 `http://127.0.0.1:<port>/`；
- 在 **SSH / 模拟 SSH** 实验机上，播放器会自动在本机开一个临时 `127.0.0.1` 端口并把请求转发到远端 loopback 端口，预览面板会显示“本机临时端口”的提示。

工作区里的 `package.json` 声明了 `"type": "module"`，所以 `server.js` 可以直接使用 `import`；请保留它，不要删除。

请补全 `server.js` 里的 TODO：

1. 用 `node:http` 在 `127.0.0.1` 的临时端口 `0` 上启动服务器；
2. 在监听回调里打印单独一行 `MULTILAB_PREVIEW_URL=http://127.0.0.1:<实际端口>/`；
3. 根路径返回一个带 `live-clock`、`live-status` 等元素的 HTML 页面，`/api/status` 返回 JSON `{ "ok": true, ... }`；页面里的脚本每秒请求 `/api/status` 更新状态。页面样式可以使用 `--ml-*` 主题变量，并监听 `multilab:preview-theme` 消息更新 `<style id="multilab-preview-theme">`，这样实时预览会跟随播放器的明暗主题（完整写法见答案）。

点 **检查** 时，检查脚本会自动启动 `server.js`、等待 URL 行、请求页面和 `/api/status`，然后结束子进程。运行中的预览可以通过底栏的 **中断** 停止；关闭终端、切换步骤、重连或切换环境时，临时转发隧道也会被清理。
