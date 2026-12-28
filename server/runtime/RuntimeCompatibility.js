export const TUTORIAL_CAPABILITIES = Object.freeze(['tty', 'compile', 'debug', 'signals']);

function normalizeToken(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function normalizeRuntimeCompatibilityRequirements(requirements = {}) {
  const platform = normalizeToken(requirements?.platform).slice(0, 64) || null;
  const rawCapabilities = Array.isArray(requirements?.capabilities) ? requirements.capabilities : [];
  const capabilities = [];
  for (const raw of rawCapabilities) {
    const name = normalizeToken(raw).slice(0, 64);
    if (name && !capabilities.includes(name)) capabilities.push(name);
    if (capabilities.length >= 32) break;
  }
  return { platform, capabilities };
}

function capabilitySupported(name, capabilities) {
  if (!capabilities || typeof capabilities !== 'object') return null;
  if (name === 'tty') return Boolean(capabilities.interactiveTerminal);
  if (name === 'compile') return Boolean(capabilities.exec);
  if (name === 'debug') return Boolean(capabilities.interactiveTerminal && capabilities.exec);
  if (name === 'signals') return Boolean(capabilities.interactiveTerminal);
  return false;
}

/**
 * Diagnostic-only compatibility for platform/capabilities declarations.
 * It never installs tools or changes command permissions; missing values mean
 * the lab is not connected/known yet and therefore produce no warnings.
 */
export function evaluateRuntimeCompatibility(
  requirements = {},
  { platform = null, capabilities = null } = {},
) {
  const required = normalizeRuntimeCompatibilityRequirements(requirements);
  const actualPlatform = normalizeToken(platform) || null;
  const capabilityMap = capabilities && typeof capabilities === 'object' ? capabilities : null;

  const platformState = required.platform
    ? {
      required: required.platform,
      actual: actualPlatform,
      status: !actualPlatform
        ? 'unknown'
        : actualPlatform === required.platform ? 'ok' : 'warn',
    }
    : null;

  const capabilityStates = required.capabilities.map(name => {
    const known = TUTORIAL_CAPABILITIES.includes(name);
    const supported = capabilityMap
      ? (known ? Boolean(capabilitySupported(name, capabilityMap)) : false)
      : null;
    return {
      name,
      known,
      supported,
      status: supported === null ? 'unknown' : supported ? 'ok' : 'warn',
    };
  });

  const warnings = [];
  if (platformState?.status === 'warn') {
    warnings.push({
      code: 'platform_mismatch',
      required: platformState.required,
      actual: platformState.actual,
    });
  }
  for (const capability of capabilityStates) {
    if (capability.status !== 'warn') continue;
    warnings.push({
      code: capability.known ? 'capability_unsupported' : 'capability_unknown',
      capability: capability.name,
    });
  }

  return { platform: platformState, capabilities: capabilityStates, warnings };
}
