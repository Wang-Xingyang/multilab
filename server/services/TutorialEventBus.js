import {
  TUTORIAL_EVENT,
  TUTORIAL_EVENT_TYPES,
  tutorialEventMatchesScope,
  validateTutorialEventData,
} from '../../shared/event-contract.js';

function normalizeScopeValue(value) {
  if (value === undefined || value === null || value === '') return null;
  return value;
}

/**
 * Thin, in-process event bus for tutorial-scoped lifecycle events.
 * Producers publish one envelope; WebSocket and other adapters subscribe.
 * No raw runtime handles or service objects are carried by events.
 */
export class TutorialEventBus {
  constructor() {
    this.listeners = new Set();
    this.seq = 0;
    this.sessionEpoch = 0;
    this.runtimeSession = null;
  }

  /**
   * Track the active runtime session explicitly. The first non-null session
   * and every replacement advance `sessionEpoch`; clearing to null does not.
   */
  setRuntimeSession(session = null) {
    const next = session || null;
    if (next === this.runtimeSession) return this.sessionEpoch;
    this.runtimeSession = next;
    if (next) this.sessionEpoch += 1;
    return this.sessionEpoch;
  }

  subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('tutorial event listener must be a function');
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  publish({
    type,
    tutorialId = null,
    stepId = null,
    generation = null,
    data = null,
    at = Date.now(),
  } = {}) {
    if (typeof type !== 'string' || !type) {
      throw new TypeError('tutorial event type is required');
    }
    if (!TUTORIAL_EVENT_TYPES.includes(type)) {
      throw new TypeError(`unknown tutorial event type: ${type}`);
    }
    const validatedData = validateTutorialEventData(type, data);
    this.seq += 1;
    const event = {
      seq: this.seq,
      type,
      tutorialId: normalizeScopeValue(tutorialId),
      stepId: normalizeScopeValue(stepId),
      generation: normalizeScopeValue(generation),
      sessionEpoch: this.sessionEpoch,
      at: typeof at === 'number' ? at : Date.now(),
      data: validatedData,
    };
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        console.warn(`[events] tutorial event listener failed: ${error.message}`);
      }
    }
    return event;
  }

  /** Scope matcher for preview/adapter consumers. Only present fields constrain. */
  static matchesScope(event, scope = {}) {
    return tutorialEventMatchesScope(event, scope);
  }
}

export { TUTORIAL_EVENT };
