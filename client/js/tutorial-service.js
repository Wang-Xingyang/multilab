import { apiGet, apiJson } from './api.js';

export async function fetchTutorialList() {
  return apiGet('/api/tutorials');
}

export async function fetchTutorial(id) {
  return apiGet(`/api/tutorials/${encodeURIComponent(id)}`);
}

export async function fetchStepState(tutorial, step) {
  return apiJson('/api/steps/load', { tutorial, step });
}
