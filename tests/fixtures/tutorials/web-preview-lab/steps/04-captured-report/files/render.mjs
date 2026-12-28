import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = path.join(HERE, 'data', 'events.json');

async function main() {
  const data = JSON.parse(await readFile(DATA_FILE, 'utf8'));
  // TODO: 根据 data 生成 HTML，并先打印 MULTILAB_PREVIEW_HTML 再输出文档
  void data;
  throw new Error('TODO: 捕获 HTML 报告尚未实现');
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
