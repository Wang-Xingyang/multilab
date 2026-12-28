const pipelineEl = document.getElementById('pipeline');
const phaseEl = document.getElementById('phase');
const counterEl = document.getElementById('counter');
const progressEl = document.getElementById('progress');
const stepBtn = document.getElementById('step-btn');
const autoBtn = document.getElementById('auto-btn');
const resetBtn = document.getElementById('reset-btn');
const emptyEl = document.getElementById('inspector-empty');
const bodyEl = document.getElementById('inspector-body');
const detailNoEl = document.getElementById('detail-no');
const detailNameEl = document.getElementById('detail-name');
const detailCommandEl = document.getElementById('detail-command');
const detailInputEl = document.getElementById('detail-input');
const detailOutputEl = document.getElementById('detail-output');
const detailTimeEl = document.getElementById('detail-time');
const detailNoteEl = document.getElementById('detail-note');
const detailArtifactEl = document.getElementById('detail-artifact');

let stages = [];
let cursor = -1;
let timer = null;

function stopAuto() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  autoBtn.textContent = '自动播放';
}

function render() {
  const doneCount = cursor + 1;
  counterEl.textContent = `${doneCount} / ${stages.length}`;
  progressEl.style.width = `${stages.length ? (doneCount / stages.length) * 100 : 0}%`;
  phaseEl.textContent = cursor < 0 ? 'idle' : cursor >= stages.length - 1 ? 'done' : 'running';
  phaseEl.className = `status-pill ${cursor < 0 ? '' : cursor >= stages.length - 1 ? 'done' : 'running'}`;
  stepBtn.disabled = cursor >= stages.length - 1;
  resetBtn.disabled = cursor < 0;

  [...pipelineEl.children].forEach((el, index) => {
    el.classList.toggle('active', index === cursor);
    el.classList.toggle('done', index < cursor);
  });

  const stage = stages[cursor];
  if (!stage) {
    emptyEl.hidden = false;
    bodyEl.hidden = true;
    return;
  }
  emptyEl.hidden = true;
  bodyEl.hidden = false;
  detailNoEl.textContent = String(cursor + 1).padStart(2, '0');
  detailNameEl.textContent = stage.name;
  detailCommandEl.textContent = stage.command;
  detailInputEl.textContent = stage.input;
  detailOutputEl.textContent = stage.output;
  detailTimeEl.textContent = stage.time;
  detailNoteEl.textContent = stage.note;
  detailArtifactEl.textContent = stage.artifact;
}

function stepOnce() {
  if (cursor >= stages.length - 1) return;
  cursor += 1;
  render();
  if (cursor >= stages.length - 1) stopAuto();
}

function reset() {
  stopAuto();
  cursor = -1;
  render();
}

function startAuto() {
  if (timer) {
    stopAuto();
    return;
  }
  if (cursor >= stages.length - 1) cursor = -1;
  autoBtn.textContent = '暂停';
  stepOnce();
  timer = setInterval(() => {
    if (cursor >= stages.length - 1) {
      stopAuto();
      return;
    }
    stepOnce();
  }, 900);
}

function buildList() {
  pipelineEl.textContent = '';
  stages.forEach((stage, index) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'stage';
    const idx = document.createElement('span');
    idx.className = 'stage-index';
    idx.textContent = `STEP ${String(index + 1).padStart(2, '0')}`;
    const name = document.createElement('span');
    name.className = 'stage-name';
    name.textContent = stage.name;
    const out = document.createElement('span');
    out.className = 'stage-out';
    out.textContent = stage.output;
    btn.append(idx, name, out);
    btn.addEventListener('click', () => {
      stopAuto();
      cursor = index;
      render();
    });
    pipelineEl.appendChild(btn);
  });
}

async function init() {
  try {
    const response = await fetch('stages.json');
    const data = await response.json();
    stages = Array.isArray(data.stages) ? data.stages : [];
    buildList();
    render();
    document.documentElement.dataset.ready = '1';
  } catch (error) {
    pipelineEl.textContent = `加载失败：${error.message}`;
  }
}

stepBtn.addEventListener('click', () => {
  stopAuto();
  stepOnce();
});
autoBtn.addEventListener('click', startAuto);
resetBtn.addEventListener('click', reset);

init();
