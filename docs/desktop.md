# Desktop App (Windows, Electron)

Status: implemented for `0.2.0` (`desktop/` workspace, `client/js/desktop-settings.js`,
`electron-builder.yml`, `.github/workflows/windows-desktop.yml`). Keep this
document in sync with the code when the desktop shell changes.

## Goals

- Ship a Windows desktop app (`.exe`) that starts the existing Node player on this
  computer and shows the existing client UI in its own window, with no external
  browser, terminal, or `.env` editing required.
- Provide a settings entry inside the app for the tutorial directory, runtime data
  directory, and server port, persisted in a per-user config file.
- Keep the desktop app in the same repository and npm workspace as the web player;
  the server, shared code, client, built-in tutorials, and web usage stay unchanged.
- Keep the app on loopback only, with no authentication surface added.

## Non-Goals

- No `wsl.exe` local-lab integration and no native Windows local lab. On Windows the
  local lab provider remains disabled (`server/platform.js`), and the learner
  connects an SSH lab (a WSL Ubuntu running `sshd`, or any Linux machine) from the
  environment popover, as today.
- No developer-mode toggle in the UI. `MULTILAB_DEV_TOOLS` stays a developer-only
  environment variable; the desktop app runs with `NODE_ENV=production` so the trace
  panel is off by default.
- No auto-update, code signing, MSI, ARM64, or macOS/Linux installers in the first
  cut. Only Windows x64 NSIS installer and portable exe.
- No tests, fixtures, docs, CI files, `.env`, or development state in the packaged
  app.

## Architecture

The desktop app is a thin Electron shell around the existing server:

```text
Electron main process (Windows)
  ├─ reads/writes config.json under app.getPath('userData')
  ├─ starts server/index.js in a child process with config-derived env
  ├─ creates one BrowserWindow pointed at http://127.0.0.1:<port>
  └─ owns the server process lifecycle (restart on settings save, stop on quit)

server child process (Electron ELECTRON_RUN_AS_NODE / utilityProcess)
  └─ unchanged Express + WebSocket player, SSH lab runtime, Monaco/xterm UI
```

- The server is started as a child process rather than imported into the main
  process so a settings change can restart it cleanly and a server crash does not
  take down the window. It uses `utilityProcess.fork` so the packaged app does not
  need an external Node runtime.
- The window loads the loopback URL only. Navigation to external origins is
  blocked (`will-navigate`) and external links open in the system browser.
  Context isolation stays on, Node integration stays off, and a narrow preload
  bridge exposes only the desktop settings API.
- Loopback only: the desktop app always passes `HOST=127.0.0.1`. The configured
  port is tried first; if it is occupied, the main process picks the next free
  loopback port and shows the actual URL in the window. A second app launch
  focuses the existing window instead of starting a second server.
- The server process environment derived from the desktop config:
  - `TUTORIALS_DIR` = configured tutorial directory, or omitted to use bundled
    `builtin-tutorials/`
  - `RUNTIME_STATE_DIR` = configured runtime data directory
  - `PACKAGE_LIBRARY_DIR` = `<runtime data directory>/packages`
  - `PORT`, `HOST=127.0.0.1`, `NODE_ENV=production`
  - `MULTILAB_DESKTOP=1` makes the server ignore `server/.env`; `config.json` is the
    only desktop configuration source.
  - Optional developer overrides (`MULTILAB_DEV_TOOLS=1`, etc.) are still honored
    when set in the launching environment.
- First run on Windows boots in offline read-only mode because the local lab is
  unsupported; the learner opens Environment and connects an SSH lab. SSH passwords
  stay in memory only, as today.

## Configuration

Config file: `config.json` in Electron `userData`:

- Windows: `%APPDATA%\MultiLab\config.json`
- Linux development: `~/.config/MultiLab/config.json`

Schema:

```json
{
  "tutorialsDir": null,
  "runtimeDataDir": null,
  "port": 3000
}
```

- `tutorialsDir`: `null` means the bundled `builtin-tutorials/`. A string is an
  absolute host directory; saving rejects non-directories and paths that do not
  exist. An empty directory is allowed (the picker simply has no tutorials).
- `runtimeDataDir`: `null` means `<userData>/data`. A string is an absolute host
  directory, created on demand by the server. It replaces the repository
  `../.multilab-data` default used in development.
- `port`: integer `1024`-`65535`, default `3000`. An occupied port falls back to a
  free loopback port at startup and is not written back to config.
- Unknown fields are ignored and never persisted. The file contains no secrets.
- Precedence: saved config > defaults. Command-line overrides (`--tutorials-dir`,
  `--data-dir`, `--port`) apply to a single run and are not saved; they exist for
  troubleshooting.
- Tutorial directory changes take effect after the server restarts. The settings
  save flow restarts the server process and reloads the window.

## Settings Entry

The settings UI lives in the existing client so its styles and localization match
the rest of the app, and is shown only when the preload bridge
(`window.multilabDesktop`) is present. Browser usage is unchanged.

- Entry points: a settings item in the Electron application menu (`Ctrl+,`) and a
  "Desktop settings" item in the MultiLab brand menu, rendered only in desktop
  mode (hidden in browser usage).
- Fields:
  - Tutorial directory: read-only path field, native folder picker, "Use bundled
    tutorials" reset, validation message.
  - Runtime data directory: path field with folder picker and reset to default.
  - Port: number input with range validation.
  - Read-only info: config file path, app version, "Open config folder" action.
- No developer-mode control. No duplicate of the environment popover's SSH
  settings; SSH connection fields stay where they are today.
- Preload API (`window.multilabDesktop`):
  - `getSettings()` → `{ settings, defaults, paths: { configPath, bundledTutorials, defaultDataDir }, appVersion }`
  - `saveSettings(patch)` → validates, writes `config.json`, restarts the server,
    resolves with `{ ok, settings, error }`
  - `chooseDirectory(options)` → native folder dialog, returns path or `null`
  - `openConfigFolder()` → opens `userData` in the OS file manager
- Client implementation: one settings modal module plus a desktop-only entry
  button; strings go through the existing Chinese/English UI copy.

## Packaging

New npm workspace `desktop/` in the same repository:

```text
desktop/
  package.json          # electron + electron-builder devDependencies
  main.js               # app lifecycle, config, server child process, window
  preload.cjs           # window.multilabDesktop bridge
  config.js             # config validation, env derivation, CLI overrides
  assets/icon.ico       # Windows app icon (+ icon.png for Linux dev windows)
electron-builder.yml    # root packaging config (app dir is the repository root)
```

The root `package.json` is the Electron app manifest (`main: desktop/main.js`) and
holds the runtime dependencies so electron-builder collects them into the packaged
`node_modules/`; the `server/` workspace keeps its scripts and optional `node-pty`
(local labs only, not packaged).

Root scripts: `npm run desktop:dev` (run Electron against the working tree),
`npm run desktop:dist` (electron-builder package). Root, `server/`, and `desktop/`
versions stay aligned (`0.2.0` for this feature).

electron-builder Windows targets: `nsis` (installer, per-user, desktop and Start
Menu shortcuts) and `portable` (single exe), x64 only. App id:
`com.wangxingyang.multilab`. No code signing: unsigned builds may trigger a
SmartScreen warning.

`files` whitelist for the packaged app:

- `server/`, `client/`, `shared/`, `builtin-tutorials/`
- root `package.json` and production runtime dependencies only
- `desktop/` main/preload/config/assets files

Excluded: `tests/`, `docs/`, `.github/`, `.env`, `.multilab-data/`, `screenshot-demo/`,
`node-pty` (optional, only needed for local labs, which Windows does not use), and
all dev dependencies. `asar` is enabled.

Windows builds are produced by a new GitHub Actions workflow
`.github/workflows/windows-desktop.yml` on `windows-latest`:

- Triggers: `workflow_dispatch`, and `v*` tag pushes.
- Steps: `npm ci`, run existing tests, `npm run desktop:dist`, upload the installer
  and portable exe as workflow artifacts.
- On `v*` tags, attach the two exes to the matching GitHub Release
  (`contents: write` permission).
- Linux hosts can run the shell for development (`npm run desktop:dev`), but the
  Windows exe artifacts come from the Windows runner.

## Versioning And Release Flow

- Version bump for this feature: `0.2.0` in root `package.json`,
  `server/package.json`, and `desktop/package.json`.
- Development happens in the development repository, then changed files are copied
  to the public repository as a new commit on top of `ed5349f` (`v0.1.0`). Do not
  amend, rebase, or force-push the public branch, and do not move `v0.1.0`.
- After CI is green, create tag `v0.2.0` and publish a GitHub Release whose body
  summarizes the desktop app and settings entry; the Windows workflow attaches the
  exe assets to that release.

## Security Notes

- Loopback binding only; the desktop app never sets `HOST` to a non-loopback
  address.
- Preload bridge exposes only the four settings methods above; no Node APIs reach
  the page. The window is locked to the local server origin.
- Config paths are validated as absolute directories; the folder picker is the only
  path-entry path in the UI.
- SSH passwords and other credentials never enter `config.json`.
- Request `Origin`/`Host` validation remains a separate optional hardening item.

## Testing

- Node-level tests for the desktop config module (defaults, validation, derived
  server env, CLI overrides) run on Linux and Windows in `npm test`
  (`tests/desktop-tests.mjs`).
- Client UI test for the settings modal using an injected `window.multilabDesktop`
  stub, plus a check that the entry is absent and hidden in browser mode.
- Existing `npm test` and `npm run test:ui` must keep passing unchanged.
- A manual smoke check on a machine with a display: launch `npm run desktop:dev`,
  open the brand menu settings item, save settings, and confirm the window reloads with the new
  server. Windows CI builds the installers; it does not run a GUI smoke test.
- If `npm install` skips Electron's install script (newer npm versions require
  explicit script approval), run `node node_modules/electron/install.js` once
  before `npm run desktop:dev`.

## Deferred

- `wsl.exe` direct local lab for Windows.
- Code signing and auto-update.
- macOS and Linux installers; ARM64 builds.
- Developer-mode UI toggle.
- In-app tutorial folder watching without restart.
