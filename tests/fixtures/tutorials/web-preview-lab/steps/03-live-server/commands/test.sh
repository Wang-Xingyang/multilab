#!/bin/bash
set -u

node --input-type=module - <<'JS'
import { spawn } from 'node:child_process';

const child = spawn('node', ['server.js'], {
  cwd: process.cwd(),
  stdio: ['ignore', 'pipe', 'pipe'],
});

let output = '';
let stderr = '';
let started = false;

const timer = setTimeout(() => {
  fail('等待 MULTILAB_PREVIEW_URL 超时');
}, 8000);

function cleanup(code) {
  clearTimeout(timer);
  try { child.kill('SIGTERM'); } catch { /* ignore */ }
  setTimeout(() => {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
    process.exit(code);
  }, 150);
}

function fail(message) {
  console.error(`FAIL: ${message}`);
  if (output) console.error(`stdout:\n${output}`);
  if (stderr) console.error(`stderr:\n${stderr}`);
  cleanup(1);
}

child.stderr.on('data', chunk => { stderr += chunk; });
child.on('exit', (code, signal) => {
  if (!started) fail(`server.js 提前退出 (code=${code}, signal=${signal})`);
});

child.stdout.on('data', async chunk => {
  output += chunk;
  if (started) return;
  const match = output.match(/MULTILAB_PREVIEW_URL=(http:\/\/127\.0\.0\.1:(\d+)\/)/);
  if (!match) return;
  started = true;
  try {
    const pageRes = await fetch(match[1]);
    const page = await pageRes.text();
    if (!pageRes.ok || !page.includes('id="live-status"') || !page.includes('/api/status')) {
      fail('根路径没有返回预期的实时页面');
      return;
    }
    const statusRes = await fetch(`${match[1]}api/status`);
    const status = await statusRes.json();
    if (!statusRes.ok || status.ok !== true || typeof status.requestCount !== 'number') {
      fail('api/status 返回不符合预期');
      return;
    }
    console.log('PASS: 实时服务器输出 URL、页面与 /api/status 均正常');
    cleanup(0);
  } catch (error) {
    fail(`请求实时服务器失败: ${error.message}`);
  }
});
JS
