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

  const dataText = await readFile(path.join(SRC, 'data.json'), 'utf8');
  const data = JSON.parse(dataText);
  const template = await readFile(path.join(SRC, 'index.html'), 'utf8');
  const indexHtml = template.replaceAll('{{TITLE}}', String(data.title || 'Generated Site'));

  await mkdir(path.join(outDir, 'assets'), { recursive: true });
  await writeFile(path.join(outDir, 'index.html'), indexHtml, 'utf8');
  await writeFile(path.join(outDir, 'assets', 'style.css'), await readFile(path.join(SRC, 'style.css'), 'utf8'), 'utf8');
  await writeFile(path.join(outDir, 'assets', 'app.js'), await readFile(path.join(SRC, 'app.js'), 'utf8'), 'utf8');
  await writeFile(path.join(outDir, 'data.json'), dataText, 'utf8');
  await writeFile(path.join(outDir, 'logo.svg'), await readFile(path.join(SRC, 'logo.svg'), 'utf8'), 'utf8');
  console.log(`generated site: ${outDir}`);
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
