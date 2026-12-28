/**
 * Shared shapes for RuntimeProvider / RuntimeSession.
 *
 * Callers (CommandService, SaveService, WorkspaceService, diagnostics)
 * talk to these shapes — not a concrete transport.
 *
 * File IO is byte-preserving: RuntimeSession.readFiles() returns file entries
 * with raw `Buffer` content, and writeFiles() accepts `Buffer`/`Uint8Array` or
 * UTF-8 string content without decoding/re-encoding bytes. Text vs binary
 * classification happens above the runtime layer (server/util/fileContent.js).
 */

import { AppError } from '../http/AppError.js';

export const DEFAULT_CAPTURED_TIMEOUT_MS = 30_000;

export const REQUIRED_PROVIDER_METHODS = [
  'capabilities',
  'probe',
  'workspaceStrategy',
  'planSession',
  'applySession',
  'startSession',
];

export const REQUIRED_SESSION_METHODS = [
  'prepareSession',
  'prepareWorkspaceDir',
  'exec',
  'writeFiles',
  'readFiles',
  'uploadScript',
  'runCaptured',
  'attachTerminal',
  'attachCommand',
  'interrupt',
  'resize',
  'tempScriptPath',
  'pointWorkspace',
  'watchFilesystem',
  'exportWorkspaceArchive',
  'setPythonEnvironment',
  'clearToolProbeCache',
  'setTutorialDataId',
  'preparePreviewOutput',
  'statPreviewOutput',
  'readPreviewOutput',
  'openPreviewTunnel',
  'openProcess',
  'onLifecycle',
  'dispose',
];

function missingMethods(owner, methods) {
  return methods.filter(name => typeof owner?.[name] !== 'function');
}

export function validateRuntimeProvider(provider) {
  if (!provider || typeof provider !== 'object') {
    throw new AppError('runtime_config_error', 'RuntimeProvider must be an object', {
      statusCode: 500,
    });
  }
  if (!provider.id || !provider.kind) {
    throw new AppError('runtime_config_error', 'RuntimeProvider must declare id and kind', {
      statusCode: 500,
    });
  }
  const missing = missingMethods(provider, REQUIRED_PROVIDER_METHODS);
  if (missing.length) {
    throw new AppError(
      'runtime_config_error',
      `RuntimeProvider ${provider.kind} missing methods: ${missing.join(', ')}`,
      { statusCode: 500, provider: provider.kind }
    );
  }
  return provider;
}

export function validateRuntimeSession(session, {
  methods = REQUIRED_SESSION_METHODS,
  provider = null,
} = {}) {
  if (!session || typeof session !== 'object') {
    throw new AppError('runtime_config_error', 'RuntimeSession must be an object', {
      statusCode: 500,
      ...(provider ? { provider } : {}),
    });
  }
  const missing = missingMethods(session, methods);
  if (missing.length) {
    throw new AppError(
      'runtime_config_error',
      `RuntimeSession${provider ? ` (${provider})` : ''} missing methods: ${missing.join(', ')}`,
      { statusCode: 500, ...(provider ? { provider } : {}) }
    );
  }
  return session;
}

export function unimplementedProviderError(providerId, method) {
  const error = new AppError(
    'provider_unimplemented',
    `${providerId} runtime provider is a placeholder; ${method} is not implemented yet`,
    { statusCode: 501, provider: providerId }
  );
  return error;
}

export function describeCapabilities({
  implemented = true,
  interactiveTerminal = true,
  capturedCommands = true,
  exec = true,
  workspaceRetarget = false,
  nativeWatch = false,
} = {}) {
  return {
    implemented: Boolean(implemented),
    interactiveTerminal: Boolean(interactiveTerminal),
    capturedCommands: Boolean(capturedCommands),
    exec: Boolean(exec),
    workspaceRetarget: Boolean(workspaceRetarget),
    nativeWatch: Boolean(nativeWatch),
  };
}

export function describeProbe({
  ok = false,
  implemented = true,
  ready = false,
  reason = null,
  details = null,
  capabilities = null,
} = {}) {
  return {
    ok: Boolean(ok),
    implemented: Boolean(implemented),
    ready: Boolean(ready),
    reason: reason || null,
    details: details || null,
    capabilities: capabilities || describeCapabilities({ implemented }),
  };
}

/** Manifest `timeout_sec` → milliseconds for captured commands. */
export function capturedTimeoutMs(command, fallbackMs = DEFAULT_CAPTURED_TIMEOUT_MS) {
  const sec = Number(command?.timeout_sec);
  if (Number.isFinite(sec) && sec > 0) return Math.round(sec * 1000);
  const fallback = Number(fallbackMs);
  return Number.isFinite(fallback) && fallback > 0 ? fallback : DEFAULT_CAPTURED_TIMEOUT_MS;
}
