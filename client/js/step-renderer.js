import { state, currentStepObj, currentTutorialKey } from './state.js';
import { applyStepCommands } from './panel-layout.js';
import { renderTutorialMarkdown } from './content-renderer.js';
import { renderEmptyStepHtml } from './views/tutorialView.js';

// The tutorial panel keeps one scroll container across renders. Reset it when
// the displayed view identity changes (step/tutorial switch, non-step state)
// but keep the reader's position when the same step re-renders (environment
// switch, transient load failure recovery).
let renderedTutorialViewKey = null;

function renderTutorialContent(viewKey, render) {
  const content = document.getElementById('tutorial-content');
  if (!content) return;
  const viewChanged = viewKey !== renderedTutorialViewKey;
  render(content);
  if (viewChanged) content.scrollTop = 0;
  renderedTutorialViewKey = viewKey;
}

export function renderTutorialContentState(html, viewKey = 'state') {
  renderTutorialContent(String(viewKey), content => {
    content.innerHTML = html;
  });
}

export function renderTutorialStepText() {
  const step = currentStepObj();
  if (!state.currentTutorial || !step) {
    renderTutorialContentState(renderEmptyStepHtml(), 'state:empty');
    return;
  }
  const tutorialKey = currentTutorialKey();
  renderTutorialContent(`step:${tutorialKey}:${step.id}`, content => {
    renderTutorialMarkdown(content, step.instructions || '', {
      sourceKey: tutorialKey,
      stepId: step.id,
    });
  });
  applyStepCommands();
}
