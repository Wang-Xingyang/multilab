const tabsEl = document.getElementById('tabs');
const badgeEl = document.getElementById('badge');
const tooltipEl = document.getElementById('tooltip');
const rowsEl = document.getElementById('rows');
const platformEl = document.getElementById('platform');

let data = null;
let active = 'blocked';

function renderRows(target, rows) {
  target.textContent = '';
  rows.forEach(row => {
    const line = document.createElement('div');
    line.className = 'row';
    const name = document.createElement('code');
    name.textContent = row.name;
    const state = document.createElement('span');
    state.className = `state ${row.ok === true ? 'ok' : row.ok === false ? 'bad' : 'dim'}`;
    state.textContent = row.state;
    line.append(name, state);
    target.appendChild(line);
  });
}

function render() {
  const state = data.states.find(item => item.id === active) || data.states[0];
  badgeEl.textContent = state.badge;
  badgeEl.className = `badge ${state.tone}`;
  tooltipEl.textContent = `悬停提示：${state.tooltip}`;
  renderRows(rowsEl, state.rows);
  renderRows(platformEl, state.platform);
  tabsEl.textContent = '';
  data.states.forEach(item => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = item.id === active ? 'active' : '';
    btn.textContent = item.label;
    btn.addEventListener('click', () => {
      active = item.id;
      render();
    });
    tabsEl.appendChild(btn);
  });
}

fetch('states.json')
  .then(response => response.json())
  .then(json => {
    data = json;
    render();
    document.documentElement.dataset.ready = '1';
  })
  .catch(error => {
    badgeEl.textContent = `加载失败：${error.message}`;
  });
