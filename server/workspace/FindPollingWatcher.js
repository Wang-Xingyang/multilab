/**
 * Fallback workspace watcher: poll `find` through RuntimeSession.exec.
 *
 * This is the copy-strategy watch path (SSH labs).
 * Host-local labs use host `fs.watch` plus this poll as a safety net.
 * Does not require a MultiLab-specific agent on the lab machine.
 *
 * onChange() fires when paths change or an existing file's content changes.
 *
 * @returns {{ stop: () => void }}
 */
import { AppError } from '../http/AppError.js';
import { withRuntimeTraceReason } from '../runtime/RuntimeTrace.js';
import { diffWorkspaceSignatures, workspaceSignatureFromFiles } from './WorkspaceTree.js';

export const DEFAULT_FIND_POLL_INTERVAL_MS = 5000;

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function normalizeSignature(stdout) {
  return String(stdout || '')
    .split('\n')
    .filter(Boolean)
    .sort()
    .join('\n');
}

export function createFindPollingWatcher(
  session,
  onChange,
  { intervalMs = DEFAULT_FIND_POLL_INTERVAL_MS, maxDepth = 6, workspaceDir } = {},
) {
  if (typeof onChange !== 'function') {
    throw new AppError('runtime_config_error', 'createFindPollingWatcher: onChange must be a function', {
      statusCode: 500,
    });
  }
  if (!session) {
    throw new AppError('runtime_config_error', 'createFindPollingWatcher: runtime session is required', {
      statusCode: 500,
    });
  }
  const root = workspaceDir || session.workspaceDir;
  if (!root) {
    throw new AppError('runtime_config_error', 'createFindPollingWatcher: workspaceDir is required', {
      statusCode: 500,
    });
  }

  // -H: follow a symlink start path (workspace may point at a save dir)
  // without following symlinks inside the tree. Hash file contents so edits
  // to existing files are observed, not only path-set changes.
  const script = [
    `root=${shellQuote(root)}`,
    `find -H "$root" -maxdepth ${maxDepth} -mindepth 1 \\( -type d -o -type f \\) -print0 | while IFS= read -r -d '' p; do`,
    '  rel=${p#"$root"/}',
    `  if [ -d "$p" ]; then printf 'd\\t%s\\n' "$rel";`,
    `  else hash=$(sha256sum "$p" 2>/dev/null | cut -d' ' -f1); printf 'f\\t%s\\t%s\\n' "$rel" "$hash"; fi`,
    'done',
  ].join('\n');
  const cmd = ['bash', '-lc', script];

  let timer = null;
  let lastSignature = null;
  let signatureVersion = 0;
  let inFlight = false;
  let stopped = false;

  const tick = async () => {
    if (stopped || inFlight) return;
    inFlight = true;
    const version = signatureVersion;
    try {
      const result = await withRuntimeTraceReason(
        'watch:find-poll',
        () => session.exec(cmd, { cwd: '/' })
      );
      if (stopped || version !== signatureVersion) return;
      if (result.exitCode !== 0) return;
      const signature = normalizeSignature(result.stdout);
      if (lastSignature !== null && signature !== lastSignature) {
        onChange(diffWorkspaceSignatures(lastSignature, signature));
      }
      lastSignature = signature;
    } catch {
      // swallow — next tick retries
    } finally {
      inFlight = false;
    }
  };

  tick();
  timer = setInterval(tick, intervalMs);

  return {
    stop() {
      stopped = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
    adoptSnapshot(files) {
      signatureVersion += 1;
      lastSignature = workspaceSignatureFromFiles(files, { maxDepth });
    },
  };
}
