import fs from 'fs/promises';
import path from 'path';
import { LocalRuntimeProvider, LocalRuntimeSession } from './LocalRuntimeProvider.js';
import { describeCapabilities } from './RuntimeContract.js';
import { describeCopyStrategy } from '../workspace/WorkspaceStrategy.js';
import { CANONICAL_WORKSPACE } from './localShellEnv.js';
import { createLocalTcpForward } from './PreviewTunnel.js';

/**
 * Simulated SSH runtime session: local machine, but the workspace is an
 * isolated directory treated as a copy-strategy remote workspace. Paths and
 * scripts are rewritten the way the SSH provider maps the canonical workspace.
 */
export class SimulatedSshRuntimeSession extends LocalRuntimeSession {
  constructor(opts = {}) {
    super(opts);
    this.previewTunnels = new Set();
  }

  async exec(cmdArray, opts = {}) {
    const mapped = (cmdArray || []).map(arg => rewriteLocalPath(String(arg), this.workspaceLink));
    const cwd = opts.cwd ? rewriteLocalPath(String(opts.cwd), this.workspaceLink) : this.workspaceLink;
    return super.exec(mapped, { ...opts, cwd });
  }

  tempScriptPath(stepId, commandId) {
    const tmpDir = path.join(path.dirname(this.workspaceLink), 'simulated-ssh-tmp');
    return path.join(tmpDir, `${stepId}.${commandId}.sh`);
  }

  async uploadScript(script, remotePath) {
    this.assertPrepared('uploadScript');
    const dest = rewriteLocalPath(String(remotePath), this.workspaceLink);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    return super.uploadScript(script, dest);
  }

  async openPreviewTunnel({ host, port } = {}) {
    this.assertPrepared('openPreviewTunnel');
    const tunnel = await createLocalTcpForward({ host, port });
    const entry = {
      ...tunnel,
      close: async () => {
        this.previewTunnels.delete(entry);
        await tunnel.close();
      },
    };
    this.previewTunnels.add(entry);
    return entry;
  }

  async dispose() {
    this.ready = false;
    const tunnels = [...this.previewTunnels];
    this.previewTunnels.clear();
    await Promise.allSettled(tunnels.map(tunnel => tunnel.close()));
    await super.dispose();
  }

  async pointWorkspace() {
    // Copy strategy never retargets the lab workspace at a host save dir.
  }
}

function rewriteLocalPath(value, workspaceLink) {
  return String(value || '').split(CANONICAL_WORKSPACE).join(workspaceLink);
}

/**
 * Development-only stand-in for an SSH lab. It uses the local machine but
 * selects the copy workspace strategy and find-polling watcher, and pairs
 * with fixed per-operation delay in RuntimeInstrumentation. Enabled only when
 * MULTILAB_SIMULATE_SSH is set; normal local mode is a separate provider path.
 */
export class SimulatedSshRuntimeProvider extends LocalRuntimeProvider {
  constructor({
    workspaceDir = CANONICAL_WORKSPACE,
    hostSavesDir = null,
    runtimeStateDir = path.join(process.cwd(), '.multilab-data'),
    notebookPython = null,
  } = {}) {
    const workspaceLink = path.join(runtimeStateDir, 'simulated-ssh', 'workspace');
    super({ workspaceDir, hostSavesDir, workspaceLink, notebookPython });
    this.id = 'local-simulated-ssh';
    this.simulatedSsh = true;
    this.session = new SimulatedSshRuntimeSession({
      provider: this,
      workspaceLink,
      idleWorkspace: this.idleWorkspace,
      hostSavesDir,
      logicalWorkspace: workspaceDir,
      python: notebookPython,
    });
  }

  planSession(env = {}) {
    const plan = super.planSession(env);
    return {
      ...plan,
      workspaceStrategy: this.workspaceStrategy(env),
      fingerprint: `simulated-ssh|${plan.workspaceDir}|${plan.workspaceLink}`,
    };
  }

  workspaceStrategy(env = {}) {
    const location = env.workspace || this.workspaceDir || CANONICAL_WORKSPACE;
    return describeCopyStrategy({ location, reason: 'simulated-ssh' });
  }

  capabilities() {
    return describeCapabilities({
      implemented: true,
      interactiveTerminal: true,
      capturedCommands: true,
      exec: true,
      workspaceRetarget: false,
      nativeWatch: false,
    });
  }
}
