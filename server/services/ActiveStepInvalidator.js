/**
 * Centralizes cleanup around replacing or discarding the active host archive:
 * stop execution runtimes before touching files, and detach the lab workspace
 * so stale lab content cannot flush over the new host saves.
 */
export class ActiveStepInvalidator {
  constructor({ session, workspaceService, livePreview = null, shutdownNotebookKernel = async () => {} }) {
    this.session = session;
    this.workspaceService = workspaceService;
    this.livePreview = livePreview;
    this.shutdownNotebookKernel = shutdownNotebookKernel;
  }

  async stopRuntimes(reason) {
    await this.shutdownNotebookKernel(reason);
    await this.livePreview?.stopAll?.();
  }

  forgetActiveStep() {
    this.session.clearActiveStep();
    this.workspaceService.forgetLabWorkspace();
  }
}
