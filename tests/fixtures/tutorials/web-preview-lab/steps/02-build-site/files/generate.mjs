import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, 'src');

async function main() {
  const outDir = process.env.MULTILAB_PREVIEW_DIR;
  if (!outDir) {
    throw new Error('MULTILAB_PREVIEW_DIR 未设置；请在播放器里点击预览');
  }
  // TODO: 读取 src/ 下的模板与资源，把标题替换后写入 outDir
  // 需要生成 index.html、assets/style.css、assets/app.js、data.json、logo.svg
  void SRC;
  void mkdir;
  void readFile;
  void writeFile;
  throw new Error('TODO: 生成多文件站点尚未实现');
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
