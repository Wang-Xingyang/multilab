import { localLabSupported as defaultLocalLabSupported } from '../platform.js';
import { AppError } from '../http/AppError.js';
import { validateRuntimeProvider, validateRuntimeSession } from './RuntimeContract.js';

export class RuntimeManager {
  constructor({
    providers = {},
    localLabSupported = defaultLocalLabSupported,
    selectedProviderKind = null,
    onSessionChange = null,
  } = {}) {
    this.providers = {};
    for (const provider of Object.values(providers)) {
      validateRuntimeProvider(provider);
      this.providers[provider.kind] = provider;
    }
    this.localLabSupported = localLabSupported;
    this.selectedProviderKind = null;
    this.setSelectedProviderKind(selectedProviderKind);
    this.activeProviderKind = null;
    this.activeSession = null;
    this.activeFingerprint = null;
    this.onSessionChange = typeof onSessionChange === 'function' ? onSessionChange : null;
  }

  #notifySessionChange(session) {
    if (!this.onSessionChange) return;
    try {
      this.onSessionChange(session);
    } catch (error) {
      console.warn(`[runtime] session change listener failed: ${error.message}`);
    }
  }

  setSelectedProviderKind(kind) {
    if (!kind || !this.providers[kind]) {
      this.selectedProviderKind = null;
      return null;
    }
    this.selectedProviderKind = kind;
    return this.selectedProviderKind;
  }

  getSelectedProviderKind() {
    return this.selectedProviderKind;
  }

  registerProvider(provider) {
    validateRuntimeProvider(provider);
    this.providers[provider.kind] = provider;
  }

  listProviders() {
    return Object.values(this.providers).map(provider => ({
      id: provider.id,
      kind: provider.kind,
      capabilities: provider.capabilities(),
    }));
  }

  getProvider(kind) {
    if (!kind) {
      throw new AppError('provider_missing', 'runtime provider is not selected', { statusCode: 409 });
    }
    const provider = this.providers[kind];
    if (!provider) {
      throw new AppError(
        'provider_missing',
        `No runtime provider registered for kind: ${kind}`,
        { statusCode: 409, provider: kind }
      );
    }
    return provider;
  }

  findProvider(kind) {
    return kind ? this.providers[kind] || null : null;
  }

  sessionsForProvider(kind) {
    if (!kind) return [];
    const sessions = new Set();
    const provider = this.findProvider(kind);
    if (provider?.session) sessions.add(provider.session);
    if (this.activeSession && this.activeProviderKind === kind) sessions.add(this.activeSession);
    return [...sessions];
  }

  invalidateToolCaches(kind) {
    if (!kind) return;
    this.findProvider(kind)?.clearToolVersionCache?.();
    for (const session of this.sessionsForProvider(kind)) {
      session.clearToolProbeCache?.();
    }
  }

  getActiveProvider() {
    if (!this.activeProviderKind) return null;
    return this.providers[this.activeProviderKind] || null;
  }

  getActiveProviderKind() {
    return this.activeProviderKind;
  }

  getSession() {
    if (!this.activeSession) {
      throw new AppError('lab_unconfigured', 'Lab is not connected; connect SSH in Diagnostics', {
        statusCode: 503,
      });
    }
    return this.activeSession;
  }

  hasSession() {
    return Boolean(this.activeSession);
  }

  async clearSession() {
    const session = this.activeSession;
    this.activeProviderKind = null;
    this.activeSession = null;
    this.activeFingerprint = null;
    this.#notifySessionChange(null);
    if (session) {
      await session.dispose();
    }
  }

  describeSession() {
    try {
      const session = this.getSession();
      const ready = typeof session.ready === 'boolean' ? session.ready : true;
      return {
        session_ready: ready,
        provider: this.activeProviderKind,
      };
    } catch {
      return { session_ready: false, provider: this.activeProviderKind };
    }
  }

  async probe(providerKind = this.activeProviderKind, options = {}) {
    const kind = providerKind || null;
    if (!kind) return null;
    return this.getProvider(kind).probe(options);
  }

  async ensureActiveSession() {
    if (!this.activeSession) {
      throw new AppError('lab_unconfigured', 'Lab is not connected; connect SSH in Diagnostics', {
        statusCode: 503,
      });
    }
    return this.ensureForProvider(this.activeProviderKind);
  }

  async ensureForProvider(providerKind, env = {}, { fresh = false } = {}) {
    const provider = this.getProvider(providerKind);
    const plan = provider.planSession(env);
    const workspaceStrategy = plan.workspaceStrategy || provider.workspaceStrategy(env);

    if (
      !fresh
      && this.activeSession
      && this.activeProviderKind === provider.kind
      && this.activeFingerprint === plan.fingerprint
    ) {
      await this.activeSession.prepareSession();
      return {
        session: this.activeSession,
        provider,
        replaced: false,
        plan,
        workspaceStrategy: this.activeSession.workspaceStrategy || workspaceStrategy,
      };
    }

    await provider.applySession(env);
    const session = validateRuntimeSession(await provider.startSession(), {
      provider: provider.kind,
    });
    session.workspaceStrategy = workspaceStrategy;
    const replaced = Boolean(
      this.activeProviderKind && (
        this.activeProviderKind !== provider.kind
        || this.activeFingerprint !== plan.fingerprint
        || this.activeSession !== session
      )
    );
    if (replaced && this.activeSession && this.activeSession !== session) {
      await this.activeSession.dispose();
    }

    this.activeProviderKind = provider.kind;
    this.activeSession = session;
    this.activeFingerprint = plan.fingerprint;
    this.#notifySessionChange(session);

    return {
      session,
      provider,
      replaced,
      plan,
      workspaceStrategy,
    };
  }
}
