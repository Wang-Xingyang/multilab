#!/usr/bin/env node
/**
 * Workspace IO latency check (host-local path).
 *
 * Usage:
 *   node tests/workspace-latency.mjs
 */

import assert from 'assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { describeHostLocalStrategy } from '../server/workspace/WorkspaceStrategy.js';
import { createHostFsWatcher } from '../server/workspace/HostFsWatcher.js';
import {
  listHostWorkspaceTree,
  writeHostWorkspaceFiles,
} from '../server/workspace/HostWorkspace.js';

function ms(start) {
  return Math.round((performance.now() - start) * 10) / 10;
}

const files = Array.from({ length: 20 }, (_, i) => ({
  name: `f${String(i).padStart(2, '0')}.c`,
  content: `int x${i};\n`,
}));

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ml-ws-latency-'));
const hostPath = path.join(tmp, 'live');
const strategy = describeHostLocalStrategy({
  location: '/home/student/workspace',
  hostPath,
});

let t0 = performance.now();
await writeHostWorkspaceFiles(strategy, files);
const hostWriteMs = ms(t0);

t0 = performance.now();
const tree = await listHostWorkspaceTree(strategy, { depth: 4 });
const hostListMs = ms(t0);
assert.equal(tree.entries.length, 20);

let watchMs = null;
{
  const extra = path.join(hostPath, 'watch-new.c');
  const started = performance.now();
  const notified = new Promise((resolve, reject) => {
    const watcher = createHostFsWatcher(strategy, () => {
      watcher.stop();
      resolve(ms(started));
    }, { debounceMs: 40 });
    setTimeout(() => {
      watcher.stop();
      reject(new Error('host watch timeout'));
    }, 1500);
  });
  await new Promise(resolve => setTimeout(resolve, 50));
  await fs.writeFile(extra, 'int w;\n');
  watchMs = await notified;
}

console.log('Host-local path:');
console.log(`  write 20 small files: ${hostWriteMs} ms`);
console.log(`  listTree depth 4:     ${hostListMs} ms`);
console.log(`  host-fs watch notify: ${watchMs} ms`);

await fs.rm(tmp, { recursive: true, force: true });

const ok = hostWriteMs < 50 && hostListMs < 20 && watchMs < 400;
console.log(ok ? '\nLatency check: OK' : '\nLatency check: slower than expected (not a hard fail)');
process.exit(0);
