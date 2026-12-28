import http from 'node:http';

const startedAt = Date.now();

const server = http.createServer((req, res) => {
  // TODO: 为 / 返回页面 HTML，为 /api/status 返回 JSON
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('TODO: live preview server');
});

server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  // TODO: 打印 MULTILAB_PREVIEW_URL=http://127.0.0.1:<port>/
  console.log(`server listening on ${address.port}`);
});
