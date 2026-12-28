const envListEl = document.getElementById('env-list');
const packagesEl = document.getElementById('packages');
const stagesEl = document.getElementById('stages');
const interpreterEl = document.getElementById('interpreter');
const readyPillEl = document.getElementById('ready-pill');
const envHintEl = document.getElementById('env-hint');

let data = null;
let selected = 0;

function render() {
  const env = data.environments[selected];
  envListEl.textContent = '';
  data.environments.forEach((item, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `env${index === selected ? ' active' : ''}`;
    const left = document.createElement('span');
    left.textContent = item.label;
    const right = document.createElement('small');
    right.textContent = item.type;
    button.append(left, right);
    button.addEventListener('click', () => {
      selected = index;
      render();
    });
    envListEl.appendChild(button);
  });

  packagesEl.textContent = '';
  let okCount = 0;
  for (const name of data.packages) {
    const version = env.installed[name];
    if (version) okCount += 1;
    const chip = document.createElement('span');
    chip.className = `pkg ${version ? 'ok' : 'missing'}`;
    chip.textContent = version ? `${name} ${version}` : `${name} 缺失`;
    packagesEl.appendChild(chip);
  }
  const allOk = okCount === data.packages.length;
  readyPillEl.textContent = allOk ? '依赖满足' : `缺 ${data.packages.length - okCount} 个包`;
  readyPillEl.className = `pill ${allOk ? 'ok' : 'warn'}`;
  envHintEl.textContent = allOk ? '这个环境可以完成全部步骤' : '缺少依赖时，检查或预览会失败';
  interpreterEl.textContent = env.interpreter;
}

function renderStages() {
  stagesEl.textContent = '';
  data.stages.forEach((stage, index) => {
    const row = document.createElement('div');
    row.className = 'stage';
    const badge = document.createElement('b');
    badge.textContent = String(index + 1);
    const text = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = stage.name;
    const detail = document.createElement('span');
    detail.textContent = stage.detail;
    text.append(title, detail);
    row.append(badge, text);
    stagesEl.appendChild(row);
  });
}

async function init() {
  try {
    const response = await fetch('envs.json');
    data = await response.json();
    renderStages();
    render();
    document.documentElement.dataset.ready = '1';
  } catch (error) {
    document.getElementById('ready-pill').textContent = `加载失败：${error.message}`;
  }
}

init();
