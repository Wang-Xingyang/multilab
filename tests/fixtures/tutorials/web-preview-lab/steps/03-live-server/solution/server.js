import http from 'node:http';

const startedAt = Date.now();
let requestCount = 0;

const PAGE_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>实时预览 · Node 开发服务器</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; min-height: 100%; background: var(--ml-bg, #14171d); color: var(--ml-text, #e6edf7); font: 13px/1.45 var(--ml-font-ui, system-ui, sans-serif); }
  body { padding: 12px 14px; }
  .shell { max-width: 960px; margin: 0 auto; display: flex; flex-direction: column; gap: 10px; }
  .hero { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
  .eyebrow { margin: 0 0 2px; color: var(--ml-text-dim, #9aa7b8); font-size: 11px; letter-spacing: .04em; text-transform: uppercase; }
  h1 { margin: 0; font-size: 19px; }
  .subtitle { margin: 3px 0 0; color: var(--ml-text-dim, #9aa7b8); font-size: 12px; }
  .pill { flex: none; padding: 3px 9px; border-radius: 999px; border: 1px solid var(--ml-border, #2f3a4a); background: var(--ml-surface-2, #223042); color: var(--ml-text-dim, #9aa7b8); font-size: 11px; }
  .pill.ok { color: var(--ml-success, #4ec9b0); border-color: var(--ml-success, #4ec9b0); }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 8px; }
  .card { border: 1px solid var(--ml-border, #2f3a4a); border-radius: var(--ml-radius, 8px); background: var(--ml-surface, #1b2230); padding: 9px 11px; }
  .card span { display: block; color: var(--ml-text-dim, #9aa7b8); font-size: 11px; }
  .card strong { font-size: 17px; color: var(--ml-accent, #3b9ec7); font-variant-numeric: tabular-nums; }
  .panel { border: 1px solid var(--ml-border, #2f3a4a); border-radius: var(--ml-radius, 8px); background: var(--ml-surface, #1b2230); padding: 10px 11px; display: flex; flex-direction: column; gap: 8px; }
  .tick-list { display: flex; flex-wrap: wrap; gap: 5px; min-height: 24px; }
  .tick { padding: 2px 7px; border-radius: 999px; background: var(--ml-surface-2, #223042); color: var(--ml-text-dim, #9aa7b8); font-size: 11px; }
  .tick.latest { color: #fff; background: var(--ml-accent, #2a7d9e); }
  .foot { color: var(--ml-text-dim, #9aa7b8); font-size: 12px; }
</style>
<script>
(function () {
  var styleId = 'multilab-preview-theme';
  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || data.type !== 'multilab:preview-theme' || typeof data.css !== 'string') return;
    var style = document.getElementById(styleId);
    if (!style) {
      style = document.createElement('style');
      style.id = styleId;
      (document.head || document.documentElement).appendChild(style);
    }
    style.textContent = data.css;
  });
})();
</script>
</head>
<body>
<main class="shell">
  <header class="hero">
    <div>
      <p class="eyebrow">web-preview-lab · live server</p>
      <h1 id="live-title">实时预览 · Node 开发服务器</h1>
      <p class="subtitle">页面每秒请求 /api/status；预览面板被转发时地址栏显示本机临时端口</p>
    </div>
    <span class="pill" id="live-status">连接中</span>
  </header>
  <section class="cards">
    <div class="card"><span>服务器时间</span><strong id="live-clock">--:--:--</strong></div>
    <div class="card"><span>运行时长</span><strong id="live-uptime">0 s</strong></div>
    <div class="card"><span>已处理请求</span><strong id="live-count">0</strong></div>
  </section>
  <section class="panel">
    <strong>最近收到的状态轮询</strong>
    <div class="tick-list" id="live-ticks"></div>
  </section>
  <footer class="foot">中断底栏命令或切换步骤后，服务器进程和转发隧道会被清理。</footer>
</main>
<script>
const statusEl = document.getElementById('live-status');
const ticksEl = document.getElementById('live-ticks');
let ticks = [];
function formatTime(date) {
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map(value => String(value).padStart(2, '0'))
    .join(':');
}
async function refresh() {
  try {
    const response = await fetch('/api/status', { cache: 'no-store' });
    const data = await response.json();
    statusEl.textContent = '运行中';
    statusEl.className = 'pill ok';
    document.getElementById('live-clock').textContent = formatTime(new Date());
    document.getElementById('live-uptime').textContent = data.uptimeSec + ' s';
    document.getElementById('live-count').textContent = String(data.requestCount);
    ticks = [...ticks.slice(-9), data.uptimeSec];
    ticksEl.textContent = '';
    ticks.forEach((value, index) => {
      const span = document.createElement('span');
      span.className = 'tick' + (index === ticks.length - 1 ? ' latest' : '');
      span.textContent = 't=' + value + 's';
      ticksEl.appendChild(span);
    });
  } catch (error) {
    statusEl.textContent = '已断开';
    statusEl.className = 'pill';
  }
}
refresh();
setInterval(refresh, 1000);
</script>
</body>
</html>
`;

const server = http.createServer((req, res) => {
  requestCount += 1;
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  if (url.pathname === '/api/status') {
    const body = JSON.stringify({
      ok: true,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      requestCount,
      now: new Date().toISOString(),
    });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(body);
    return;
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(PAGE_HTML);
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

server.listen(0, '127.0.0.1', () => {
  const { port } = server.address();
  console.log(`MULTILAB_PREVIEW_URL=http://127.0.0.1:${port}/`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  });
}
