# 生成多文件静态站点

这一步练习 **生成预览目录**（`terminal: captured` 的 `preview` 命令）。工作区里有 `src/` 下的模板和资源文件；需要补全 `generate.mjs`，在 `MULTILAB_PREVIEW_DIR` 指向的侧目录中生成一个可独立加载的站点：

```text
$MULTILAB_PREVIEW_DIR/
  index.html
  assets/style.css
  assets/app.js
  data.json
  logo.svg
```

要求：

- 读取 `src/data.json`，把 `src/index.html` 中的 `{{TITLE}}` 替换为 JSON 里的 `title`；
- 把 `src/style.css`、`src/app.js` 复制到 `assets/`，把 `src/logo.svg` 复制到根目录；
- 把 `src/data.json` 复制到输出根目录，让 `assets/app.js` 里的 `fetch("data.json")` 和页面中的 logo 图像都能通过相对路径加载。

提示：用 `node:fs/promises` 的 `readFile`/`writeFile`/`mkdir`，用 `fileURLToPath(import.meta.url)` 找到 `generate.mjs` 所在目录，用 `process.env.MULTILAB_PREVIEW_DIR` 取得输出目录。

完成后点 **检查** 验证产物；点 **预览** 后播放器会把这个侧目录作为只读资源提供给沙盒 iframe，CSS、JS、JSON 和 SVG 都使用相对路径加载。侧目录是临时缓存，不会写入步骤存档；切换步骤或重连后需要再次点击 **预览**。
