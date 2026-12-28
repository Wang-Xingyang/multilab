import { localLabSupported as defaultLocalLabSupported } from './platform.js';
import { isLoopbackHost } from './config.js';

/**
 * Start only the environment the learner previously selected. With no saved
 * selection the player stays offline (read-only) and creates no local
 * workspace; local is an explicit first-run choice, never a platform default.
 */
export async function bootRuntime({
  sshRuntimeProvider,
  runtimeManager,
  environmentStore = null,
  localLabSupported = defaultLocalLabSupported,
}) {
  await sshRuntimeProvider.loadSavedConnection();
  const preference = environmentStore ? await environmentStore.read() : { kind: null };
  const kind = preference?.kind || null;

  if (kind === 'local') {
    if (!localLabSupported()) {
      runtimeManager.setSelectedProviderKind?.(null);
      return { provider: null, plan: null };
    }
    runtimeManager.setSelectedProviderKind?.('local');
    try {
      return await runtimeManager.ensureForProvider('local');
    } catch (error) {
      console.warn(`Local lab not ready: ${error.message}`);
      return { provider: null, plan: null, error };
    }
  }

  if (kind === 'ssh') {
    runtimeManager.setSelectedProviderKind?.('ssh');
    const conn = sshRuntimeProvider.describeConnection();
    if (!conn.host || !conn.username) {
      return { provider: null, plan: null };
    }
    try {
      return await runtimeManager.ensureForProvider('ssh');
    } catch (error) {
      console.warn(`SSH lab not ready: ${error.message}`);
      return { provider: null, plan: null, error };
    }
  }

  runtimeManager.setSelectedProviderKind?.(null);
  return { provider: null, plan: null };
}

export function logBootBanner({ ensured, config, sshRuntimeProvider, workspaceService }) {
  const host = config.host || '127.0.0.1';
  const loopback = isLoopbackHost(host);
  const displayHost = loopback
    ? 'localhost'
    : (host.includes(':') && !host.startsWith('[') ? `[${host}]` : host);
  console.log(`\n  MultiLab running at  http://${displayHost}:${config.port}\n`);
  if (!loopback) {
    console.warn(`  Warning: listening on ${host}, not only this computer. MultiLab has no authentication; anyone who can reach this address can use the connected lab.`);
  }
  console.log(`  Player: ${process.platform}`);
  const provider = ensured?.provider;
  if (!provider) {
    console.log('  Lab: not connected — read-only mode; open Environment to create a local lab or connect SSH');
    console.log('  Stop with Ctrl+C\n');
    return;
  }
  console.log(`  Lab: ${provider.kind}`);
  if (provider.kind === 'ssh') {
    const conn = sshRuntimeProvider.describeConnection();
    console.log(`  SSH: ${conn.username}@${conn.host}:${conn.port}`);
  } else {
    console.log('  Lab: this computer');
  }
  const workspace = ensured.workspaceStrategy || workspaceService.describe();
  console.log(`  Workspace: ${workspace.kind}${workspace.hostPath ? ` → ${workspace.hostPath}` : ''}`);
  if (config.simulateSsh) {
    console.log(`  Dev: simulated SSH (copy workspace + ${config.simulatedSshLatencyMs || 0}ms per transport call)`);
  }
  if (config.devTools !== false) {
    console.log('  Dev: runtime communication trace enabled in header');
  }
  console.log('  Stop with Ctrl+C\n');
}
