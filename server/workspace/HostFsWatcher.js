import { watch } from 'fs';
import { hostStructureSignature } from './HostWorkspace.js';
import { diffWorkspaceSignatures, workspaceSignatureFromFiles } from './WorkspaceTree.js';
import { AppError } from '../http/AppError.js';

/**
 * Host-side watcher for host-local workspaces.
 * Debounces bursts, then compares path + content signatures so edits to
 * existing files are detected as external changes too.
 *
 * @returns {{ stop: () => void }}
 */
export function createHostFsWatcher(strategy, onChange, { debounceMs = 75, maxDepth = 6 } = {}) {
  if (typeof onChange !== 'function') {
    throw new AppError('runtime_config_error', 'createHostFsWatcher: onChange must be a function', {
      statusCode: 500,
    });
  }
  if (!strategy?.hostPath) {
    throw new AppError('runtime_config_error', 'createHostFsWatcher: strategy.hostPath is required', {
      statusCode: 500,
    });
  }

  let timer = null;
  let lastSignature = null;
  let signatureVersion = 0;
  let inFlight = false;
  let stopped = false;

  const compare = async () => {
    if (stopped || inFlight) return;
    inFlight = true;
    const version = signatureVersion;
    try {
      const signature = await hostStructureSignature(strategy, { maxDepth });
      if (stopped || version !== signatureVersion) return;
      if (lastSignature !== null && signature !== lastSignature) {
        onChange(diffWorkspaceSignatures(lastSignature, signature));
      }
      lastSignature = signature;
    } catch {
      // next event retries
    } finally {
      inFlight = false;
    }
  };

  const schedule = () => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      compare();
    }, debounceMs);
  };

  // Signature compare uses strategy.hostPath (the current step files/).
  const watchRoots = uniqueExistingPaths([
    strategy.hostPath,
  ]);
  if (!watchRoots.length) {
    throw new AppError('runtime_config_error', 'createHostFsWatcher: no watchable host path', {
      statusCode: 500,
    });
  }

  const watchers = watchRoots.map(root => {
    const watcher = watch(root, { recursive: true }, () => {
      schedule();
    });
    watcher.on('error', () => {
      // Keep the connection alive; the next successful event rescans.
    });
    return watcher;
  });

  compare();

  return {
    stop() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      for (const watcher of watchers) {
        try { watcher.close(); } catch { /* already closed */ }
      }
    },
    adoptSnapshot(files) {
      signatureVersion += 1;
      lastSignature = workspaceSignatureFromFiles(files, { maxDepth });
    },
  };
}

function uniqueExistingPaths(paths) {
  const seen = new Set();
  const out = [];
  for (const raw of paths) {
    if (!raw) continue;
    const resolved = String(raw);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    out.push(resolved);
  }
  return out;
}
