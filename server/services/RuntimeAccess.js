/**
 * Narrow runtime port used by step/save services.
 *
 * Exposes only live runtime availability. Provider selection, SSH connection
 * policy, session preparation, and cleanup stay in RuntimeManager /
 * RuntimeCoordinator.
 */
export class RuntimeAccess {
  constructor({ runtimeManager }) {
    this.runtimeManager = runtimeManager;
  }

  isAvailable() {
    return Boolean(this.runtimeManager?.hasSession?.());
  }
}
