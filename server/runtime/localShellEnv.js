import os from 'os';
import path from 'path';
import { DEFAULT_WORKSPACE_LOCATION } from '../../shared/workspace.js';
import { pythonEnvRcLines } from './PythonEnvironment.js';
import { SHELL_EVENT_PROMPT, SHELL_EVENT_START } from './ShellEvents.js';

export const LOCAL_WORKSPACE_LINK = path.join(os.homedir(), '.multilab', 'workspace');
export function localShellPidDir(home = os.homedir()) {
  return path.join(home, '.multilab', 'shells');
}
export function localWorkspaceGenFile(home = os.homedir()) {
  return path.join(home, '.multilab', 'ws-gen');
}
export const TUTORIAL_DATA_ENV = 'MULTILAB_DATA_DIR';
export const CANONICAL_WORKSPACE = DEFAULT_WORKSPACE_LOCATION;
export const SHELL_EVENT_FILE_ENV = 'MULTILAB_SHELL_EVENT_FILE';

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function posixPath(value) {
  return String(value || '').replace(/\\/g, '/');
}

export function normalizeTutorialDataId(value) {
  const id = String(value || '').trim();
  if (!id || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(id) || id.includes('..')) return null;
  return id;
}

export function tutorialDataDirFor(home, tutorialId) {
  const id = normalizeTutorialDataId(tutorialId);
  if (!id || !home || /[\0\r\n]/.test(String(home))) return null;
  return path.join(home, '.multilab', 'data', id);
}

/** Prompt shows workspace for the MultiLab workspace link; ~ stays the real home. */
export function localPromptCommand(workspace = LOCAL_WORKSPACE_LINK) {
  const ws = posixPath(workspace);
  const q = shellQuote(ws);
  return [
    'p="$PWD"',
    `t=$(readlink -f ${q} 2>/dev/null || true)`,
    `if [ "$p" = ${q} ] || { [ -n "$t" ] && [ "$p" = "$t" ]; }; then printf %s "workspace"`,
    `elif [[ "$p" == ${q}/* ]]; then printf %s "workspace/\${p#${ws}/}"`,
    `elif [ -n "$t" ] && [[ "$p" == "$t"/* ]]; then printf %s "workspace/\${p#$t/}"`,
    `elif [ "$p" = "$HOME" ]; then printf %s "~"`,
    `elif [[ "$p" == "$HOME"/* ]]; then printf %s "~\${p#$HOME}"`,
    'else printf %s "$p"; fi',
  ].join('; ');
}

export function localShellEnv({
  workspace = LOCAL_WORKSPACE_LINK,
  home = os.homedir(),
  dataDir = null,
} = {}) {
  const ps1 = [
    '\\[\\e[01;32m\\]\\u@\\h\\[\\e[00m\\]:\\[\\e[01;34m\\]',
    `$(${localPromptCommand(workspace)})`,
    '\\[\\e[00m\\]$ ',
  ].join('');
  const env = {
    ...process.env,
    HOME: home,
    TERM: process.env.TERM || 'xterm-256color',
    LANG: process.env.LANG || 'C.UTF-8',
    LC_ALL: process.env.LC_ALL || process.env.LANG || 'C.UTF-8',
    MULTILAB_WORKSPACE: posixPath(workspace),
    PS1: ps1,
  };
  if (dataDir) env[TUTORIAL_DATA_ENV] = posixPath(dataDir);
  else delete env[TUTORIAL_DATA_ENV];
  return env;
}

export function localRcFileContents({
  workspace = LOCAL_WORKSPACE_LINK,
  home = os.homedir(),
  pidDir = null,
  genFile = null,
  pythonEnv = null,
  dataDir = null,
} = {}) {
  const ws = shellQuote(posixPath(workspace));
  const gen = shellQuote(posixPath(genFile || localWorkspaceGenFile(home)));
  const pids = shellQuote(posixPath(pidDir || localShellPidDir(home)));
  const bashrc = shellQuote(path.join(home, '.bashrc'));
  const env = localShellEnv({ workspace, home, dataDir });
  const pyEnv = pythonEnvRcLines(pythonEnv);
  const dataLine = dataDir
    ? `export ${TUTORIAL_DATA_ENV}=${shellQuote(posixPath(dataDir))}`
    : `unset ${TUTORIAL_DATA_ENV}`;
  return `# MultiLab this-computer shell
[ -f ${bashrc} ] && . ${bashrc}
${pyEnv}PS1=${shellQuote(env.PS1)}
${dataLine}
export MULTILAB_WORKSPACE=${ws}
MULTILAB_WS_GEN_SEEN=
multilab_reenter_workspace() {
  local old="\${OLDPWD-}"
  cd / && cd -L ${ws} >/dev/null 2>&1 || return 1
  if [ -n "$old" ]; then OLDPWD="$old"; fi
  return 0
}
multilab_sync_workspace() {
  [ -n "\${MULTILAB_WS_SYNCING-}" ] && return 0
  MULTILAB_WS_SYNCING=1
  local gen
  gen=$(cat ${gen} 2>/dev/null || true)
  if [ "$gen" != "$MULTILAB_WS_GEN_SEEN" ] || ! pwd -P >/dev/null 2>&1; then
    if multilab_reenter_workspace; then
      MULTILAB_WS_GEN_SEEN=$gen
    fi
  fi
  MULTILAB_WS_SYNCING=
}
MULTILAB_USER_PROMPT_COMMAND="\${PROMPT_COMMAND-}"
MULTILAB_SHELL_EVENT_SEEN=
MULTILAB_SHELL_COMMAND_RUNNING=
MULTILAB_SHELL_IN_PROMPT=
multilab_emit_shell_event() {
  [ -n "\${MULTILAB_SHELL_EVENT_FILE-}" ] || return 0
  printf '%s\\n' "$1" >> "\$MULTILAB_SHELL_EVENT_FILE" 2>/dev/null || true
}
multilab_emit_prompt_text() {
  [ -n "\${MULTILAB_SHELL_EVENT_FILE-}" ] || return 0
  [ "\${BASH_VERSINFO[0]:-0}" -gt 4 ] || { [ "\${BASH_VERSINFO[0]:-0}" -eq 4 ] && [ "\${BASH_VERSINFO[1]:-0}" -ge 4 ]; } || return 0
  local raw encoded
  raw="$(eval 'printf %s "\${PS1@P}"')"
  encoded="$(printf '%s' "\$raw" | tr -d '\\001\\002' | base64 2>/dev/null | tr -d '\\r\\n')"
  if [ -n "\$encoded" ]; then
    printf 'prompt-text %s\\n' "\$encoded" >> "\$MULTILAB_SHELL_EVENT_FILE" 2>/dev/null || true
  fi
}
multilab_shell_start_hook() {
  [ -n "\${MULTILAB_SHELL_IN_PROMPT-}" ] && return 0
  [ -n "\${MULTILAB_SHELL_COMMAND_RUNNING-}" ] && return 0
  case "\${BASH_COMMAND-}" in
    multilab_*|MULTILAB_*|'') return 0 ;;
  esac
  MULTILAB_SHELL_COMMAND_RUNNING=1
  multilab_emit_shell_event ${shellQuote(SHELL_EVENT_START)}
}
multilab_shell_debug_hook() {
  multilab_sync_workspace
  multilab_shell_start_hook
}
multilab_shell_prompt_hook() {
  MULTILAB_SHELL_IN_PROMPT=1
  multilab_sync_workspace
  multilab_emit_prompt_text
  if [ -n "\${MULTILAB_SHELL_EVENT_SEEN-}" ]; then
    MULTILAB_SHELL_COMMAND_RUNNING=
    multilab_emit_shell_event ${shellQuote(SHELL_EVENT_PROMPT)}
  fi
  MULTILAB_SHELL_EVENT_SEEN=1
  if [ -n "\${MULTILAB_USER_PROMPT_COMMAND-}" ]; then
    eval "\$MULTILAB_USER_PROMPT_COMMAND"
  fi
  MULTILAB_SHELL_IN_PROMPT=
}
mkdir -p ${pids} 2>/dev/null || true
trap 'multilab_sync_workspace' USR1
echo $$ > ${pids}/$$ 2>/dev/null || true
trap "command -p rm -f ${pids}/\$\$" EXIT
multilab_reenter_workspace
PROMPT_COMMAND=multilab_shell_prompt_hook
trap 'multilab_shell_debug_hook' DEBUG
`;
}

export function signalLocalShellsScript(pidDir = localShellPidDir()) {
  const dir = posixPath(pidDir);
  return `
for f in ${shellQuote(dir)}/*; do
  [ -f "$f" ] || continue
  pid=$(basename "$f")
  case "$pid" in
    *[!0-9]*) command -p rm -f "$f"; continue ;;
  esac
  if kill -0 "$pid" 2>/dev/null; then
    kill -USR1 "$pid" 2>/dev/null || true
  else
    command -p rm -f "$f"
  fi
done
`;
}

/** Existing tutorials hardcode the canonical workspace path; rewrite for this computer. */
export function rewriteCanonicalWorkspace(script, workspace = LOCAL_WORKSPACE_LINK) {
  return String(script || '').split(CANONICAL_WORKSPACE).join(posixPath(workspace));
}
