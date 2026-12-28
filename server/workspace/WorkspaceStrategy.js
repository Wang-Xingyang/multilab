/**
 * Workspace placement is logically owned by MultiLab, but the physical
 * location and IO strategy are chosen by the runtime provider.
 *
 *   copy       — SSH lab: RuntimeSession writeFiles/readFiles sync the current
 *                step into the remote workspace
 *   host-local — player and lab are this computer: host save files/ is the
 *                lab workspace (symlink at ~/.multilab/workspace).
 */

import { DEFAULT_WORKSPACE_LOCATION } from '../../shared/workspace.js';

export { DEFAULT_WORKSPACE_LOCATION };
import { AppError } from '../http/AppError.js';

export const WORKSPACE_STRATEGY_KINDS = Object.freeze({
  COPY: 'copy',
  HOST_LOCAL: 'host-local',
});

export function describeCopyStrategy({
  location = DEFAULT_WORKSPACE_LOCATION,
  reason = 'copy',
} = {}) {
  const official = reason === 'copy'
    || reason === 'simulated-ssh'
    || reason.startsWith('platform:')
    || reason === 'windows-drive';
  return {
    kind: WORKSPACE_STRATEGY_KINDS.COPY,
    location,
    hostPath: null,
    fallback: !official,
    watch: 'find-polling',
    reason,
    capabilities: {
      fileOpsViaSession: true,
      nativeWatch: false,
      hostBindMount: false,
      hostReadable: false,
    },
  };
}

export function describeHostLocalStrategy({
  location = DEFAULT_WORKSPACE_LOCATION,
  hostPath,
  reason = 'host-local',
} = {}) {
  if (!hostPath) {
    throw new AppError('runtime_config_error', 'describeHostLocalStrategy requires hostPath', { statusCode: 500 });
  }
  return {
    kind: WORKSPACE_STRATEGY_KINDS.HOST_LOCAL,
    location,
    hostPath,
    fallback: false,
    watch: 'host-fs',
    reason,
    capabilities: {
      fileOpsViaSession: false,
      nativeWatch: true,
      hostBindMount: false,
      hostReadable: true,
    },
  };
}

export function resolveWorkspaceStrategy({
  provider = null,
  session = null,
  workspaceDir = DEFAULT_WORKSPACE_LOCATION,
} = {}) {
  if (provider) {
    return provider.workspaceStrategy();
  }
  if (session?.workspaceStrategy) {
    return session.workspaceStrategy;
  }
  const location = session?.workspaceDir
    || workspaceDir
    || DEFAULT_WORKSPACE_LOCATION;
  return describeCopyStrategy({ location });
}

export function usesHostFilesystem(strategy) {
  return Boolean(strategy?.capabilities?.hostReadable && strategy.hostPath);
}

export function usesCopyStrategy(strategy) {
  return strategy?.kind === WORKSPACE_STRATEGY_KINDS.COPY
    || Boolean(strategy?.capabilities?.fileOpsViaSession && !strategy?.capabilities?.hostReadable);
}
