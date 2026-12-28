/**
 * Host operations the notebook panel reuses from the player step flow.
 *
 * The composition root (`app.js`) injects these once during `initNotebook`;
 * notebook modules never import `step-actions.js` directly.
 */
let host = null;

export function configureNotebookHost({ saveCurrentStep, saveFile } = {}) {
  if (typeof saveCurrentStep !== 'function' || typeof saveFile !== 'function') {
    throw new Error('Notebook host requires saveCurrentStep and saveFile');
  }
  host = { saveCurrentStep, saveFile };
}

function requireHost() {
  if (!host) throw new Error('Notebook host is not configured');
  return host;
}

export function saveCurrentStepFromNotebook(options = {}) {
  return requireHost().saveCurrentStep(options);
}

export function saveFileFromNotebook() {
  return requireHost().saveFile();
}
