import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = path.join(HERE, 'data', 'events.json');

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

async function main() {
  const data = JSON.parse(await readFile(DATA_FILE, 'utf8'));
  const rows = data.events.map(event => `      <tr>
        <td>${escapeHtml(event.time)}</td>
        <td><span class="kind">${escapeHtml(event.kind)}</span></td>
        <td>${escapeHtml(event.detail)}</td>
        <td class="ok">${event.ok ? '通过' : '失败'}</td>
      </tr>`).join('\n');
  const okCount = data.events.filter(event => event.ok).length;
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(data.title)}</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; min-height: 100%; background: var(--ml-bg, #14171d); color: var(--ml-text, #e6edf7); font: 13px/1.45 var(--ml-font-ui, system-ui, sans-serif); }
  body { padding: 12px 14px; }
  .shell { max-width: 1040px; margin: 0 auto; display: flex; flex-direction: column; gap: 10px; }
  .hero { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
  .eyebrow { margin: 0 0 2px; color: var(--ml-text-dim, #9aa7b8); font-size: 11px; letter-spacing: .04em; text-transform: uppercase; }
  h1 { margin: 0; font-size: 19px; }
  .subtitle { margin: 3px 0 0; color: var(--ml-text-dim, #9aa7b8); font-size: 12px; }
  .pill { flex: none; padding: 3px 9px; border-radius: 999px; border: 1px solid var(--ml-border, #2f3a4a); background: var(--ml-surface-2, #223042); color: var(--ml-text-dim, #9aa7b8); font-size: 11px; }
  .pill.ok { color: var(--ml-success, #4ec9b0); border-color: var(--ml-success, #4ec9b0); }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; }
  .card { border: 1px solid var(--ml-border, #2f3a4a); border-radius: var(--ml-radius, 8px); background: var(--ml-surface, #1b2230); padding: 8px 10px; }
  .card span { display: block; color: var(--ml-text-dim, #9aa7b8); font-size: 11px; }
  .card strong { font-size: 16px; color: var(--ml-accent, #3b9ec7); }
  .panel { border: 1px solid var(--ml-border, #2f3a4a); border-radius: var(--ml-radius, 8px); background: var(--ml-surface, #1b2230); padding: 10px 11px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { text-align: left; padding: 6px 7px; border-bottom: 1px solid var(--ml-border, #2f3a4a); }
  th { color: var(--ml-text-dim, #9aa7b8); font-weight: 500; }
  td:last-child, th:last-child { text-align: right; }
  .kind { display: inline-block; padding: 2px 7px; border-radius: 999px; background: var(--ml-surface-2, #223042); font-size: 11px; }
  .ok { color: var(--ml-success, #4ec9b0); }
  .foot { color: var(--ml-text-dim, #9aa7b8); font-size: 12px; }
  .foot strong { color: var(--ml-text, #e6edf7); }
</style>
</head>
<body>
<main class="shell">
  <header class="hero">
    <div>
      <p class="eyebrow">web-preview-lab · captured HTML</p>
      <h1 id="report-title">${escapeHtml(data.title)}</h1>
      <p class="subtitle">由 render.mjs 读取 data/events.json 生成，并通过 MULTILAB_PREVIEW_HTML 输出</p>
    </div>
    <span class="pill ok">捕获成功</span>
  </header>
  <section class="cards">
    <div class="card"><span>事件总数</span><strong id="event-count">${data.events.length}</strong></div>
    <div class="card"><span>通过</span><strong>${okCount}</strong></div>
    <div class="card"><span>静态基址资源</span><strong id="theme-demo">加载中</strong></div>
  </section>
  <section class="panel">
    <table>
      <thead><tr><th>时间</th><th>类型</th><th>说明</th><th>结果</th></tr></thead>
      <tbody>
${rows}
      </tbody>
    </table>
  </section>
  <footer class="foot">相对路径 <code>theme-demo.json</code> 通过播放器为静态预览目录注入的 <code>&lt;base&gt;</code> 读取。</footer>
</main>
<script>
fetch("theme-demo.json")
  .then(response => response.json())
  .then(data => { document.getElementById("theme-demo").textContent = data.label; })
  .catch(error => { document.getElementById("theme-demo").textContent = "加载失败"; });
</script>
</body>
</html>`;

  process.stdout.write(`MULTILAB_PREVIEW_HTML\n${html}\n`);
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
