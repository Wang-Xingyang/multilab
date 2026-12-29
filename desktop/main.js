/**
 * MultiLab desktop shell (Electron).
 * Reads/writes config.json under userData, starts the existing Node player as a
 * child process on loopback, and shows it in one BrowserWindow.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, shell, utilityProcess } from 'electron';
import fs from 'fs';
import http from 'http';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  DEFAULT_SETTINGS,
  configPaths,
  deriveServerEnv,
  ensureConfigFile,
  parseCliOverrides,
  readConfigFile,
  validateSettings,
  writeConfigFile,
} from './config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const SERVER_ENTRY = path.join(APP_ROOT, 'server', 'index.js');
const BUNDLED_TUTORIALS = path.join(APP_ROOT, 'builtin-tutorials');
const ICON_PATH = path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
const APP_ID = 'com.wangxingyang.multilab';

app.setName('MultiLab');
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

let mainWindow = null;
let serverProcess = null;
let serverOrigin = '';
let currentSettings = { ...DEFAULT_SETTINGS };
let currentPaths = null;
let cliOverrides = {};
let serverStopping = false;
let quitting = false;
let lastServerStderr = '';

function localizeMenu() {
  const zh = String(app.getLocale() || '').toLowerCase().startsWith('zh');
  return zh
    ? {
      file: '文件', settings: '设置…', quit: '退出',
      edit: '编辑', view: '视图', help: '帮助',
      reload: '重新加载', toggleDevTools: '切换开发者工具', fullscreen: '切换全屏',
      github: 'GitHub 仓库',
    }
    : {
      file: 'File', settings: 'Settings…', quit: 'Quit',
      edit: 'Edit', view: 'View', help: 'Help',
      reload: 'Reload', toggleDevTools: 'Toggle Developer Tools', fullscreen: 'Toggle Full Screen',
      github: 'GitHub Repository',
    };
}

function buildMenu() {
  const labels = localizeMenu();
  const template = [
    {
      label: labels.file,
      submenu: [
        {
          label: labels.settings,
          accelerator: 'CmdOrCtrl+,',
          click: () => mainWindow?.webContents.send('desktop:open-settings'),
        },
        { type: 'separator' },
        { label: labels.quit, role: 'quit' },
      ],
    },
    {
      label: labels.edit,
      submenu: [
        { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
      ],
    },
    {
      label: labels.view,
      submenu: [
        { label: labels.reload, role: 'reload' },
        { label: labels.toggleDevTools, role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' },
        { label: labels.fullscreen, role: 'togglefullscreen' },
      ],
    },
    {
      label: labels.help,
      submenu: [
        {
          label: labels.github,
          click: () => shell.openExternal('https://github.com/Wang-Xingyang/multilab'),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, '127.0.0.1');
  });
}

async function resolveListenPort(preferred) {
  if (await isPortFree(preferred)) return preferred;
  const upper = Math.min(preferred + 20, 65535);
  for (let port = preferred + 1; port <= upper; port += 1) {
    if (await isPortFree(port)) return port;
  }
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function waitForServer(origin, child, { timeoutMs = 20000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    let settled = false;
    let exited = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener('exit', onExit);
      if (error) reject(error);
      else resolve();
    };
    const onExit = (code) => {
      exited = true;
      finish(new Error(`Server exited before it was ready (code ${code})${lastServerStderr ? `: ${lastServerStderr.trim()}` : ''}`));
    };
    child.once('exit', onExit);
    const timer = setTimeout(() => {
      finish(new Error(`Timed out waiting for the local server at ${origin}${lastServerStderr ? `: ${lastServerStderr.trim()}` : ''}`));
    }, timeoutMs);
    const poll = () => {
      if (settled) return;
      if (exited) return;
      if (Date.now() > deadline) return;
      const request = http.get(`${origin}/`, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode < 500) finish(null);
        else retry();
      });
      request.on('error', retry);
      request.setTimeout(1000, () => request.destroy());
    };
    const retry = () => {
      if (settled) return;
      if (Date.now() > deadline) return;
      setTimeout(poll, 150);
    };
    poll();
  });
}

function stopServer() {
  const child = serverProcess;
  serverProcess = null;
  if (!child) return Promise.resolve();
  serverStopping = true;
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      serverStopping = false;
      resolve();
    };
    child.once('exit', finish);
    try {
      child.kill();
    } catch {
      finish();
      return;
    }
    setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      finish();
    }, 3000);
  });
}

async function startServer(settings) {
  const port = await resolveListenPort(settings.port);
  const runSettings = { ...settings, port };
  const env = deriveServerEnv({ settings: runSettings, paths: currentPaths, baseEnv: process.env });
  lastServerStderr = '';
  serverOrigin = `http://127.0.0.1:${port}`;
  const serverCwd = app.getPath('userData');
  fs.mkdirSync(serverCwd, { recursive: true });
  const child = utilityProcess.fork(SERVER_ENTRY, [], {
    env,
    cwd: serverCwd,
    stdio: 'pipe',
    serviceName: 'MultiLab Server',
  });
  serverProcess = child;
  child.stdout?.on('data', (chunk) => process.stdout.write(chunk));
  child.stderr?.on('data', (chunk) => {
    const text = chunk.toString();
    lastServerStderr = `${lastServerStderr}${text}`.slice(-2000);
    process.stderr.write(chunk);
  });
  child.on('exit', (code) => {
    if (serverProcess === child) serverProcess = null;
    if (!serverStopping && !quitting) {
      const message = `The local MultiLab server stopped unexpectedly (code ${code})${lastServerStderr ? `: ${lastServerStderr.trim()}` : ''}`;
      console.error(message);
      dialog.showErrorBox('MultiLab', message);
    }
  });
  await waitForServer(serverOrigin, child);
  return serverOrigin;
}

function errorPageHtml(title, detail) {
  const escape = (value) => String(value || '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
  return `<!doctype html><html><head><meta charset="utf-8"><title>MultiLab</title>
<style>body{margin:0;font:14px/1.6 system-ui,sans-serif;background:#0f141b;color:#e6edf5;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px}main{max-width:640px}h1{font-size:18px}p{color:#a9b6c6;white-space:pre-wrap;overflow-wrap:anywhere}</style>
</head><body><main><h1>${escape(title)}</h1><p>${escape(detail)}</p></main></body></html>`;
}

async function showErrorPage(title, error) {
  const detail = error?.message || String(error);
  dialog.showErrorBox(title, detail);
  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(errorPageHtml(title, detail))}`);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: '#11161d',
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.webContents.on('will-navigate', (event, url) => {
    try {
      if (url.startsWith('data:')) return;
      const target = new URL(url);
      const allowed = serverOrigin ? new URL(serverOrigin) : null;
      if (allowed && target.origin === allowed.origin) return;
      event.preventDefault();
      if (target.protocol === 'http:' || target.protocol === 'https:') {
        shell.openExternal(url);
      }
    } catch {
      event.preventDefault();
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

async function restartServerAndReload() {
  await stopServer();
  await startServer(currentSettings);
  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadURL(serverOrigin);
  }
}

function registerIpc() {
  ipcMain.handle('multilab:get-settings', () => ({
    settings: { ...currentSettings },
    defaults: { ...DEFAULT_SETTINGS },
    paths: {
      configPath: currentPaths.configPath,
      bundledTutorials: currentPaths.bundledTutorials,
      defaultDataDir: currentPaths.defaultDataDir,
    },
    appVersion: app.getVersion(),
  }));

  ipcMain.handle('multilab:save-settings', async (_event, patch) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return { ok: false, error: 'Invalid settings' };
    }
    const candidate = { ...currentSettings };
    for (const key of ['tutorialsDir', 'runtimeDataDir', 'port']) {
      if (!(key in patch)) continue;
      candidate[key] = (key === 'tutorialsDir' || key === 'runtimeDataDir') && patch[key] === ''
        ? null
        : patch[key];
    }
    const result = validateSettings(candidate, { checkDirectories: true });
    if (!result.ok) {
      return { ok: false, error: result.errors.join('; ') };
    }
    try {
      currentSettings = writeConfigFile(currentPaths.configPath, result.settings);
    } catch (error) {
      return { ok: false, error: error.message || String(error) };
    }
    setTimeout(() => {
      restartServerAndReload().catch((error) => showErrorPage('MultiLab could not restart', error));
    }, 80);
    return { ok: true, settings: { ...currentSettings } };
  });

  ipcMain.handle('multilab:choose-directory', async (_event, options = {}) => {
    const title = typeof options?.title === 'string' ? options.title : undefined;
    const defaultPath = typeof options?.defaultPath === 'string' && fs.existsSync(options.defaultPath)
      ? options.defaultPath
      : undefined;
    const result = await dialog.showOpenDialog(mainWindow || undefined, {
      title,
      defaultPath,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths?.length) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('multilab:open-config-folder', async () => {
    const dir = app.getPath('userData');
    fs.mkdirSync(dir, { recursive: true });
    const error = await shell.openPath(dir);
    return { ok: !error, error: error || null };
  });
}

async function loadSettingsForStart() {
  const parsed = parseCliOverrides(process.argv.slice(1));
  if (parsed.errors.length) {
    throw new Error(`Invalid command line options: ${parsed.errors.join('; ')}`);
  }
  cliOverrides = parsed.overrides;
  const { settings: fileSettings, warnings } = readConfigFile(currentPaths.configPath);
  for (const warning of warnings) console.warn(warning);
  const candidate = { ...fileSettings, ...cliOverrides };
  const result = validateSettings(candidate, { checkDirectories: true });
  if (!result.ok) {
    throw new Error(`Invalid settings: ${result.errors.join('; ')}`);
  }
  return result.settings;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    currentPaths = configPaths(app.getPath('userData'), { bundledTutorialsDir: BUNDLED_TUTORIALS });
    try {
      ensureConfigFile(currentPaths.configPath);
    } catch (error) {
      console.warn(`Could not create default config file: ${error.message || error}`);
    }
    currentSettings = { ...DEFAULT_SETTINGS };
    registerIpc();
    buildMenu();
    createWindow();
    try {
      currentSettings = await loadSettingsForStart();
      await startServer(currentSettings);
      if (mainWindow && !mainWindow.isDestroyed()) {
        await mainWindow.loadURL(serverOrigin);
      }
    } catch (error) {
      console.error(error);
      await showErrorPage('MultiLab could not start', error);
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    quitting = true;
    try { serverProcess?.kill(); } catch { /* already gone */ }
    serverProcess = null;
  });
}
