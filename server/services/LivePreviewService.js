import crypto from 'crypto';
import { AppError } from '../http/AppError.js';
import {
  createPreviewUrlParser,
  parsePreviewUrl,
  previewForwardError,
  rewritePreviewUrlForTunnel,
} from '../runtime/PreviewTunnel.js';

/**
 * Owns live preview URL detection and forwarding for interactive preview
 * commands. One preview command corresponds to one foreground runtime process;
 * its loopback tunnel lives only while that command is active and is closed on
 * command completion, interrupt/WS close, step switch/reset, or session dispose.
 */
export class LivePreviewService {
  constructor() {
    this.contexts = new Map();
  }

  get size() {
    return this.contexts.size;
  }

  begin({
    session,
    tutorialKey,
    stepId,
    generation = null,
    commandToken = null,
    command = 'preview',
    onState = null,
  } = {}) {
    const token = commandToken || crypto.randomUUID();
    if (this.contexts.has(token)) this.stop(token);
    const context = {
      token,
      session,
      tutorialKey,
      stepId,
      generation,
      command,
      onState: typeof onState === 'function' ? onState : null,
      parser: createPreviewUrlParser(),
      ready: false,
      started: false,
      failed: false,
      stopped: false,
      tunnel: null,
      url: null,
      upstreamUrl: null,
      forwarded: false,
    };
    this.contexts.set(token, context);
    return {
      token,
      observeOutput: chunk => this.#observe(context, chunk),
      flush: () => this.#observe(context, '', { flush: true }),
      stop: () => this.stop(token),
      get active() {
        return Boolean(context.ready);
      },
      get state() {
        return {
          ready: Boolean(context.ready),
          failed: Boolean(context.failed),
          stopped: Boolean(context.stopped),
          url: context.url,
          forwarded: Boolean(context.forwarded),
        };
      },
    };
  }

  #observe(context, chunk, { flush = false } = {}) {
    if (context.stopped || context.started) return Promise.resolve(null);
    const url = flush ? context.parser.flush() : context.parser.push(chunk);
    if (!url) return Promise.resolve(null);
    context.started = true;
    return this.#activate(context, url);
  }

  async #activate(context, rawUrl) {
    let info;
    try {
      info = parsePreviewUrl(rawUrl);
    } catch (error) {
      this.#emitError(context, error, rawUrl);
      return;
    }
    try {
      const tunnel = info.loopback
        ? await context.session?.openPreviewTunnel({
          host: info.targetHost,
          port: info.port,
        })
        : null;
      if (context.stopped) {
        await this.#closeTunnel(tunnel);
        if (tunnel) return;
      }
      if (tunnel) {
        const localPort = Number(tunnel?.port ?? tunnel?.localPort);
        if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) {
          await this.#closeTunnel(tunnel);
          throw new AppError(
            'preview_forward_failed',
            'Preview tunnel did not provide a local port',
            { statusCode: 502 }
          );
        }
        context.tunnel = tunnel;
        context.forwarded = true;
        context.upstreamUrl = info.url;
        context.url = rewritePreviewUrlForTunnel(info.url, localPort);
      } else {
        context.forwarded = false;
        context.upstreamUrl = info.url;
        context.url = info.url;
      }
      if (context.stopped) {
        await this.#closeTunnel(context.tunnel);
        context.tunnel = null;
        return;
      }
      context.ready = true;
      this.#emit(context, {
        state: 'ready',
        url: context.url,
        upstreamUrl: context.upstreamUrl,
        forwarded: context.forwarded,
      });
    } catch (error) {
      if (context.stopped) return;
      const wrapped = previewForwardError(error);
      this.#emitError(context, wrapped, rawUrl);
    }
  }

  #emitError(context, error, rawUrl) {
    context.ready = false;
    context.failed = true;
    context.url = null;
    context.upstreamUrl = rawUrl || null;
    this.#emit(context, {
      state: 'error',
      code: error?.code || 'preview_forward_failed',
      detail: error?.message || String(error || 'preview forwarding failed'),
      url: rawUrl || null,
    });
  }

  #emit(context, payload) {
    if (!context.onState) return;
    try {
      context.onState({
        type: 'live_preview',
        token: context.token,
        tutorial: context.tutorialKey,
        step: context.stepId,
        generation: context.generation,
        command: context.command,
        ...payload,
      });
    } catch {
      // Client notification failures must not break command execution.
    }
  }

  async #closeTunnel(tunnel) {
    if (!tunnel) return;
    try {
      await tunnel.close();
    } catch {
      // Closing is best effort; the session dispose path also closes tunnels.
    }
  }

  stop(token) {
    const context = this.contexts.get(token);
    if (!context) return Promise.resolve();
    this.contexts.delete(token);
    const wasReady = context.ready;
    context.stopped = true;
    context.ready = false;
    const tunnel = context.tunnel;
    context.tunnel = null;
    if (wasReady) this.#emit(context, { state: 'stopped' });
    return this.#closeTunnel(tunnel);
  }

  stopForStep(tutorialKey, stepId = null) {
    const stops = [];
    for (const context of [...this.contexts.values()]) {
      if (context.tutorialKey !== tutorialKey) continue;
      if (stepId !== null && context.stepId !== stepId) continue;
      stops.push(this.stop(context.token));
    }
    return Promise.all(stops);
  }

  stopAll() {
    const stops = [...this.contexts.keys()].map(token => this.stop(token));
    return Promise.all(stops);
  }
}
