const titleEl = document.getElementById('title');
const statsEl = document.getElementById('stats');
const taskListEl = document.getElementById('task-list');
const barsEl = document.getElementById('bars');
const densityPillEl = document.getElementById('density-pill');
const boardCountEl = document.getElementById('board-count');
const viewSizeEl = document.getElementById('view-size');
const fullBtn = document.getElementById('mode-full');
const compactBtn = document.getElementById('mode-compact');
const shuffleBtn = document.getElementById('shuffle-btn');

let data = null;

function renderStats() {
  statsEl.textContent = '';
  data.stats.forEach(item => {
    const card = document.createElement('div');
    card.className = `stat ${item.tone}`;
    const label = document.createElement('span');
    label.textContent = item.label;
    const value = document.createElement('strong');
    value.textContent = item.value;
    card.append(label, value);
    statsEl.appendChild(card);
  });
}

function renderTasks() {
  taskListEl.textContent = '';
  data.tasks.forEach(task => {
    const row = document.createElement('div');
    row.className = 'task';
    const left = document.createElement('div');
    const name = document.createElement('div');
    name.textContent = task.name;
    const owner = document.createElement('small');
    owner.textContent = task.owner;
    left.append(name, owner);
    const tag = document.createElement('span');
    tag.className = `tag ${task.status}`;
    tag.textContent = task.status === 'done' ? '完成' : '进行中';
    row.append(left, tag);
    taskListEl.appendChild(row);
  });
  boardCountEl.textContent = `${data.tasks.length} 项`;
}

function renderBars() {
  barsEl.textContent = '';
  data.bars.forEach(item => {
    const row = document.createElement('div');
    row.className = 'bar-row';
    const label = document.createElement('span');
    label.textContent = item.label;
    const track = document.createElement('div');
    track.className = 'bar-track';
    const fill = document.createElement('i');
    fill.style.width = `${Math.round(item.ratio * 100)}%`;
    track.appendChild(fill);
    const value = document.createElement('span');
    value.textContent = `${Math.round(item.ratio * 100)}%`;
    row.append(label, track, value);
    barsEl.appendChild(row);
  });
}

function setMode(compact) {
  document.body.classList.toggle('compact', compact);
  fullBtn.classList.toggle('active', !compact);
  compactBtn.classList.toggle('active', compact);
  densityPillEl.textContent = compact ? '紧凑视图' : '完整视图';
}

function updateSize() {
  viewSizeEl.textContent = `${window.innerWidth} × ${window.innerHeight}`;
}

shuffleBtn.addEventListener('click', () => {
  if (!data) return;
  data.tasks = [...data.tasks].sort(() => Math.random() - 0.5);
  renderTasks();
});
fullBtn.addEventListener('click', () => setMode(false));
compactBtn.addEventListener('click', () => setMode(true));
window.addEventListener('resize', updateSize);

async function init() {
  const response = await fetch('panels.json');
  data = await response.json();
  titleEl.textContent = data.title;
  renderStats();
  renderTasks();
  renderBars();
  updateSize();
  document.documentElement.dataset.ready = '1';
}

init().catch(error => {
  densityPillEl.textContent = `加载失败：${error.message}`;
});
