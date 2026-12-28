const LABELS = { done: '完成', doing: '进行中', todo: '待办' };

async function init() {
  const response = await fetch('data.json');
  const data = await response.json();
  document.getElementById('title').textContent = data.title;
  document.getElementById('owner').textContent = `owner: ${data.owner}`;

  const summary = document.getElementById('summary');
  for (const state of ['done', 'doing', 'todo']) {
    const count = data.tasks.filter(task => task.state === state).length;
    const card = document.createElement('div');
    card.className = 'stat';
    const label = document.createElement('span');
    label.textContent = LABELS[state];
    const value = document.createElement('strong');
    value.textContent = String(count);
    card.append(label, value);
    summary.appendChild(card);
  }

  const grid = document.getElementById('tasks');
  for (const task of data.tasks) {
    const card = document.createElement('article');
    card.className = 'task';
    const head = document.createElement('div');
    head.className = 'task-head';
    const name = document.createElement('strong');
    name.textContent = task.name;
    const state = document.createElement('span');
    state.className = `state ${task.state}`;
    state.textContent = LABELS[task.state] || task.state;
    head.append(name, state);
    const small = document.createElement('small');
    small.textContent = `来自 data.json · ${task.state}`;
    card.append(head, small);
    grid.appendChild(card);
  }

  const pill = document.getElementById('status');
  pill.textContent = '相对资源已加载';
  pill.className = 'pill ok';
  document.documentElement.dataset.ready = '1';
}

init().catch(error => {
  const pill = document.getElementById('status');
  if (pill) pill.textContent = `加载失败：${error.message}`;
});
