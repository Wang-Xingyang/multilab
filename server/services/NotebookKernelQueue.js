import crypto from 'crypto';

/**
 * FIFO job queue for notebook execution and control operations (restart).
 * Owns job lifetime, the queue epoch used to cancel stale execute jobs, and
 * job_done notifications; the actual execution is delegated to the injected
 * execute callback. Control jobs run in order after the active execute job
 * has fully finished, so they observe a released execution gate.
 */
export class NotebookKernelQueue {
  constructor({ execute }) {
    this.execute = execute;
    this.pending = [];
    this.active = null;
    this.activeControl = null;
    this.draining = false;
    this.epoch = 0;
  }

  isBusy() {
    return Boolean(this.active || this.activeControl || this.pending.length);
  }

  get activeJob() {
    return this.active;
  }

  get activeControlJob() {
    return this.activeControl;
  }

  submit({ tutorial, step, generation = null, requestId = null, cells = [], onEvent = null }) {
    const job = {
      kind: 'execute',
      tutorial,
      step,
      generation,
      requestId: requestId || crypto.randomUUID(),
      cells: Array.isArray(cells) ? cells : [],
      onEvent: typeof onEvent === 'function' ? onEvent : () => {},
      cancelled: false,
      interrupted: false,
      epoch: this.epoch,
    };
    this.pending.push(job);
    this.#drain().catch(() => {});
    return job.requestId;
  }

  submitControl(run, { onEvent = null, step = null } = {}) {
    return new Promise((resolve, reject) => {
      this.pending.push({
        kind: 'control',
        run,
        onEvent: typeof onEvent === 'function' ? onEvent : null,
        step,
        cancelled: false,
        resolve,
        reject,
      });
      this.#drain().catch(() => {});
    });
  }

  isCurrent(job) {
    return !job.cancelled && job.epoch === this.epoch;
  }

  nextEpoch() {
    this.epoch += 1;
  }

  cancelPending(status = 'cancelled') {
    const kept = [];
    let dropped = 0;
    for (const job of this.pending) {
      if (job.kind === 'control') {
        kept.push(job);
        continue;
      }
      job.cancelled = true;
      this.emitJobDone(job, status);
      dropped += 1;
    }
    this.pending = kept;
    return dropped;
  }

  cancelControls(error) {
    const kept = [];
    const cancelled = [];
    for (const job of this.pending) {
      if (job.kind === 'control') cancelled.push(job);
      else kept.push(job);
    }
    this.pending = kept;
    if (this.activeControl) {
      this.activeControl.cancelled = true;
      cancelled.push(this.activeControl);
    }
    for (const job of cancelled) job.reject(error);
    return cancelled.length;
  }

  cancelActive() {
    if (!this.active) return false;
    this.active.cancelled = true;
    this.active.interrupted = false;
    return true;
  }

  emitJobDone(job, status) {
    job.onEvent({
      event: 'job_done',
      requestId: job.requestId,
      status,
    });
  }

  async #drain() {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.pending.length) {
        const job = this.pending.shift();
        if (job.kind === 'control') {
          this.activeControl = job;
          try {
            job.resolve(await job.run(job));
          } catch (error) {
            job.reject(error);
          } finally {
            this.activeControl = null;
          }
          continue;
        }
        if (!this.isCurrent(job)) {
          if (!job.cancelled) job.cancelled = true;
          this.emitJobDone(job, 'cancelled');
          continue;
        }
        this.active = job;
        try {
          await this.execute(job);
        } catch (error) {
          job.onEvent({
            event: 'error',
            requestId: job.requestId,
            code: error?.code || 'notebook_kernel_unavailable',
            message: error?.message || String(error),
          });
          this.emitJobDone(job, 'error');
        } finally {
          this.active = null;
        }
      }
    } finally {
      this.draining = false;
    }
  }
}
