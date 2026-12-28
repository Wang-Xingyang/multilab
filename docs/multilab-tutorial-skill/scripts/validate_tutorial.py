#!/usr/bin/env python3
"""MultiLab tutorial validator (file-based structure).

Checks a tutorial directory for common errors:
  - multilab.json syntax and required fields
  - step directory existence (steps/<id>/)
  - instructions.md present in each step
  - files/ directory present in editable steps
  - optional preview/ static assets have index.html
  - optional solution/ is a complete workspace snapshot (warns when it omits entry_file or files/ helpers)
  - optional step notebook_file is a valid nbformat 4 .ipynb under files/
  - command script sanity
  - step id naming (semantic slug like 01-first-program, not bare numbers)
  - optional chain id naming
  - no emoji in instructions.md or source files
  - output binaries use /tmp/ in run.sh
  - language is a non-empty string (known Monaco ids only warn)
  - runtime_requirements packages/platform/capabilities are checked (warnings only)
  - optional live_state declarations (source, script path/existence, format, web-preview warning)

Usage:
  python validate_tutorial.py <path-to-tutorial-dir>

Exit code 0 = valid, non-0 = errors found.
"""

import json
import re
import sys
from pathlib import Path

KNOWN_MONACO_LANGUAGE_HINTS = {
    'abap', 'apex', 'azcli', 'bat', 'bicep', 'c', 'clojure', 'coffeescript',
    'cpp', 'csharp', 'css', 'cypher', 'dart', 'dockerfile', 'elixir', 'flow9',
    'freemarker2', 'fsharp', 'go', 'graphql', 'handlebars', 'hcl', 'html',
    'ini', 'java', 'javascript', 'json', 'julia', 'kotlin', 'less', 'liquid',
    'lua', 'markdown', 'mdx', 'mips', 'msdax', 'mysql', 'objective-c', 'pascal',
    'perl', 'pgsql', 'php', 'plaintext', 'powershell', 'proto', 'pug', 'python',
    'r', 'razor', 'redis', 'redshift', 'restructuredtext', 'ruby', 'rust', 'scala',
    'scheme', 'scss', 'shell', 'solidity', 'sophia', 'sparql', 'sql', 'stylus',
    'swift', 'systemverilog', 'tcl', 'typescript', 'twig', 'vb', 'verilog', 'xml', 'yaml',
}
VALID_INHERIT_MODES = {'template', 'previous_save', 'overlay_template'}
VALID_COMMAND_TYPES = {'setup', 'run', 'test', 'check', 'preview', 'cleanup'}
VALID_LIVE_STATE_SOURCES = {'script', 'workspace', 'environment'}
VALID_LIVE_STATE_FORMATS = {'json', 'text'}
LIVE_STATE_KEYS = {'source', 'script', 'format'}
VALID_PACKAGE_MANAGERS = ('python', 'npm')
VALID_CAPABILITIES = {'tty', 'compile', 'debug', 'signals'}
PACKAGE_NAME_PATTERNS = {
    'python': re.compile(r'^(?=.{1,214}$)[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$'),
    'npm': re.compile(r'^(?=.{1,214}$)(?:@[A-Za-z0-9][A-Za-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]*$'),
}
PACKAGE_PANEL_TYPES = {
    'tutorial', 'editor', 'terminal', 'web-preview',
    'notebook',
}
MAX_NOTEBOOK_CELLS = 500
MAX_STEP_PANELS = 8
NOTEBOOK_CELL_TYPES = {'code', 'markdown', 'raw'}
HOST_PANEL_TYPES = {'logs', 'diagnostics'}
EMOJI_RE = re.compile(
    '[\U0001F300-\U0001F9FF\U0001FA00-\U0001FAFF\U00002600-\U000027BF]'
)
STEP_ID_RE = re.compile(r'^\d{2}-[a-z][a-z0-9-]*$')
CHAIN_ID_RE = re.compile(r'^[a-z][a-z0-9-]*$')
IMG_MD_RE = re.compile(r'!\[[^\]]*\]\(([^)]+)\)')
IMG_HTML_RE = re.compile(r'<img\b[^>]*\bsrc=["\']([^"\']+)["\']', re.I)
CONTENT_ASSET_EXTS = {'.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'}
PREVIEW_ASSET_EXTS = {
    '.html', '.htm', '.css', '.js', '.mjs', '.json', '.svg',
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico',
    '.woff', '.woff2', '.ttf', '.wasm',
}
MAX_PREVIEW_ASSET_BYTES = 10 * 1024 * 1024


def panel_type(entry):
    if isinstance(entry, str):
        return entry.strip()
    if isinstance(entry, dict):
        return str(entry.get('type') or '').strip()
    return ''


def declared_panel_types(entries):
    types = []
    if not isinstance(entries, list):
        return types
    for entry in entries:
        kind = panel_type(entry)
        if kind:
            types.append(kind)
    return types


def check_panel_list(entries, label, errors, warnings):
    if entries is None:
        return
    if not isinstance(entries, list):
        errors.append(f"{label}: panels must be an array of types or objects")
        return
    panel_count = 0
    for entry in entries:
        if not isinstance(entry, (str, dict)):
            errors.append(f"{label}: panel entries must be strings or objects with type")
            continue
        kind = panel_type(entry)
        if not kind:
            warnings.append(f"{label}: panel entry is missing type")
            continue
        if kind in HOST_PANEL_TYPES:
            warnings.append(
                f"{label}: '{kind}' is host chrome, not a package window "
                "(omit it; diagnostics/logs open from the player)"
            )
            continue
        if kind not in PACKAGE_PANEL_TYPES:
            warnings.append(f"{label}: unknown panel type '{kind}' (dropped by the player)")
            continue
        panel_count += 1
    if panel_count > MAX_STEP_PANELS:
        errors.append(
            f"{label}: declares {panel_count} panels; at most {MAX_STEP_PANELS} "
            "panels are allowed per step (extra panels are dropped by the player)"
        )


def looks_like_url(src):
    return bool(re.match(r'^[a-zA-Z][a-zA-Z0-9+.-]*:', src) or src.startswith('//'))


def strip_markdown_code(text):
    text = re.sub(r'```.*?```', '', text, flags=re.S)
    text = re.sub(r'~~~.*?~~~', '', text, flags=re.S)
    text = re.sub(r'<code\b[^>]*>.*?</code>', '', text, flags=re.S | re.I)
    return re.sub(r'`+[^`]*`+', '', text)


def check_instruction_assets(text, step_dir, tutorial_dir, step_id, warnings):
    text = strip_markdown_code(text)
    srcs = IMG_MD_RE.findall(text) + IMG_HTML_RE.findall(text)
    for src in srcs:
        src = src.strip()
        if not src:
            continue
        if looks_like_url(src):
            if src.startswith(('http://', 'https://', '//')):
                warnings.append(
                    f"step '{step_id}': remote image '{src}' will not be loaded "
                    "(use a package-relative png/jpeg/gif/webp/bmp/svg)"
                )
            continue
        ext = Path(src.split('?', 1)[0]).suffix.lower()
        if ext and ext not in CONTENT_ASSET_EXTS:
            warnings.append(
                f"step '{step_id}': image '{src}' uses unsupported type {ext} "
                "(png/jpeg/gif/webp/bmp/svg)"
            )
        escaped = False
        found = False
        for base in (step_dir, tutorial_dir):
            candidate = (base / src).resolve()
            try:
                candidate.relative_to(tutorial_dir)
            except ValueError:
                warnings.append(f"step '{step_id}': image '{src}' escapes package directory")
                escaped = True
                break
            if candidate.is_file():
                found = True
                break
        if not escaped and not found:
            warnings.append(
                f"step '{step_id}': image '{src}' not found under step dir or package root"
            )


def workspace_file_rel_paths(directory):
    if not directory.is_dir():
        return set()
    return {
        entry.relative_to(directory).as_posix()
        for entry in directory.rglob('*')
        if entry.is_file()
    }


def check_solution_dir(step, step_id, step_dir, files_dir, warnings, errors):
    solution_dir = step_dir / 'solution'
    if not solution_dir.exists():
        return
    if not solution_dir.is_dir():
        errors.append(f"step '{step_id}': solution must be a directory")
        return
    solution_files = workspace_file_rel_paths(solution_dir)
    if not solution_files:
        warnings.append(f"step '{step_id}': solution/ is empty")
        return
    entry_file = step.get('entry_file')
    if isinstance(entry_file, str) and entry_file.strip():
        normalized_entry = entry_file.strip().replace('\\', '/')
        if normalized_entry not in solution_files:
            warnings.append(
                f"step '{step_id}': solution/ replaces the whole workspace but is missing "
                f"entry_file '{normalized_entry}'"
            )
    missing = sorted(workspace_file_rel_paths(files_dir) - solution_files)
    if missing:
        shown = ', '.join(missing[:5]) + (' ...' if len(missing) > 5 else '')
        warnings.append(
            f"step '{step_id}': solution/ replaces the whole workspace but is missing "
            f"workspace file(s) from files/: {shown}; copy unchanged helper files into solution/"
        )


def check_no_emoji(text, label, errors):
    found = EMOJI_RE.findall(text)
    if found:
        errors.append(f"{label}: contains emoji/unicode symbols: {' '.join(set(found))}")


def check_runtime_requirements(requirements, manifest_name, warnings):
    if requirements is None:
        return
    if not isinstance(requirements, dict):
        warnings.append(f"{manifest_name}: runtime_requirements must be an object")
        return
    platform = requirements.get('platform')
    if platform is not None:
        if not isinstance(platform, str) or not platform.strip():
            warnings.append(f"{manifest_name}: runtime_requirements.platform must be a non-empty string")
        elif platform.strip() != platform:
            warnings.append(f"{manifest_name}: runtime_requirements.platform '{platform}' has leading or trailing whitespace")
    packages = requirements.get('packages')
    if packages is None:
        pass
    elif not isinstance(packages, dict):
        warnings.append(f"{manifest_name}: runtime_requirements.packages must be an object keyed by manager")
    else:
        for manager, declared in packages.items():
            if manager not in VALID_PACKAGE_MANAGERS:
                warnings.append(
                    f"{manifest_name}: runtime_requirements.packages has unknown manager '{manager}' "
                    f"(supported: {', '.join(VALID_PACKAGE_MANAGERS)})"
                )
                continue
            if not isinstance(declared, dict):
                warnings.append(
                    f"{manifest_name}: runtime_requirements.packages.{manager} must be an object "
                    "mapping package names to constraints"
                )
                continue
            seen = set()
            for raw_name, requirement in declared.items():
                name = raw_name.strip() if isinstance(raw_name, str) else ''
                if (not name or '..' in name
                        or not PACKAGE_NAME_PATTERNS[manager].match(name)):
                    warnings.append(
                        f"{manifest_name}: runtime_requirements.packages.{manager} has invalid package name "
                        f"'{raw_name}' (ignored at runtime)"
                    )
                    continue
                if name in seen:
                    warnings.append(
                        f"{manifest_name}: runtime_requirements.packages.{manager} lists '{name}' more than once"
                    )
                seen.add(name)
                if requirement is not None and not isinstance(requirement, str):
                    warnings.append(
                        f"{manifest_name}: runtime_requirements.packages.{manager}.{name} constraint must be a string"
                    )
    capabilities = requirements.get('capabilities')
    if capabilities is None:
        return
    if not isinstance(capabilities, list):
        warnings.append(f"{manifest_name}: runtime_requirements.capabilities must be an array of strings")
        return
    seen_caps = set()
    for capability in capabilities:
        if not isinstance(capability, str) or not capability.strip():
            warnings.append(
                f"{manifest_name}: runtime_requirements.capabilities entries must be non-empty strings "
                "(ignored at runtime)"
            )
            continue
        token = capability.strip().lower()
        if token in seen_caps:
            warnings.append(f"{manifest_name}: runtime_requirements.capabilities lists '{token}' more than once")
        seen_caps.add(token)
        if token not in VALID_CAPABILITIES:
            warnings.append(
                f"{manifest_name}: runtime_requirements.capabilities has unknown capability '{capability}' "
                f"(supported: {', '.join(sorted(VALID_CAPABILITIES))})"
            )


def validate_notebook_file(step, step_id, files_dir, errors):
    raw = step.get('notebook_file')
    if raw is None or raw == '':
        return
    label = f"step '{step_id}' notebook_file"
    if not isinstance(raw, str):
        errors.append(f"{label}: must be a string")
        return
    rel = raw.strip()
    if not rel or rel != raw:
        errors.append(f"{label}: must be a non-empty relative path without surrounding whitespace")
        return
    if Path(rel).is_absolute() or '..' in Path(rel).parts:
        errors.append(f"{label}: path must stay inside files/")
        return
    if Path(rel).suffix.lower() != '.ipynb':
        errors.append(f"{label}: must end with .ipynb")
        return
    candidate = (files_dir / rel).resolve()
    files_root = files_dir.resolve()
    try:
        candidate.relative_to(files_root)
    except ValueError:
        errors.append(f"{label}: path must stay inside files/")
        return
    if not candidate.is_file():
        errors.append(f"{label}: file not found under files/: {rel}")
        return
    try:
        notebook = json.loads(candidate.read_text(encoding='utf-8'))
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        errors.append(f"{label}: invalid JSON: {exc}")
        return
    if not isinstance(notebook, dict):
        errors.append(f"{label}: notebook root must be an object")
        return
    if notebook.get('nbformat') != 4:
        errors.append(f"{label}: nbformat must be 4")
        return
    cells = notebook.get('cells')
    if not isinstance(cells, list):
        errors.append(f"{label}: cells must be an array")
        return
    if len(cells) > MAX_NOTEBOOK_CELLS:
        errors.append(f"{label}: too many cells ({len(cells)} > {MAX_NOTEBOOK_CELLS})")
        return
    for index, cell in enumerate(cells):
        if not isinstance(cell, dict):
            errors.append(f"{label}: cell {index} must be an object")
            return
        if cell.get('cell_type') not in NOTEBOOK_CELL_TYPES:
            errors.append(
                f"{label}: cell {index} has unsupported cell_type '{cell.get('cell_type')}'"
            )
            return


def resolve_package_path(tutorial_dir, rel_path, label, errors):
    if not rel_path or Path(rel_path).is_absolute():
        errors.append(f"{label}: script path must be package-relative")
        return None
    resolved = (tutorial_dir / rel_path).resolve()
    try:
        resolved.relative_to(tutorial_dir)
    except ValueError:
        errors.append(f"{label}: script path escapes tutorial directory")
        return None
    return resolved


def validate_script(script_path, label, language, errors, warnings, command_type=None):
    if not script_path or not script_path.exists():
        errors.append(f"{label}: script file does not exist")
        return

    script_text = script_path.read_text(encoding='utf-8')
    check_no_emoji(script_text, label, errors)
    if language in ('c', 'cpp') and ('gcc' in script_text or 'g++' in script_text):
        if command_type == 'run' and '/home/student/workspace/' not in script_text:
            warnings.append(f"{label}: compile command doesn't reference /home/student/workspace/, may use relative path")
        if '-o ' in script_text and '/tmp/' not in script_text:
            warnings.append(f"{label}: compile output may not go to /tmp/")


def validate_live_state(step, step_id, tutorial_dir, errors):
    raw = step.get('live_state')
    if raw is None:
        return
    label = f"step '{step_id}' live_state"
    if not isinstance(raw, dict):
        errors.append(f"{label}: must be an object")
        return
    for key in raw:
        if key not in LIVE_STATE_KEYS:
            errors.append(f"{label}: unknown field '{key}'")
    source = raw.get('source')
    if source is None:
        source = 'script'
    if not isinstance(source, str) or source not in VALID_LIVE_STATE_SOURCES:
        errors.append(f"{label}: source must be one of: script, workspace, environment")
        return
    if source != 'script':
        if 'script' in raw:
            errors.append(f"{label}: script is only allowed when source is script")
        if 'format' in raw:
            errors.append(f"{label}: format is only allowed when source is script")
        return
    script = raw.get('script')
    if not isinstance(script, str) or not script.strip():
        errors.append(f"{label}: script must be a non-empty string")
    else:
        rel = script.strip()
        parts = rel.split('/')
        invalid = (
            rel.startswith('/')
            or '\\' in rel
            or '\0' in rel
            or len(parts) > 8
            or any(not part or part in ('.', '..') or '..' in part for part in parts)
        )
        if invalid:
            errors.append(f"{label}: invalid script path: {script}")
        else:
            script_path = (tutorial_dir / rel).resolve()
            try:
                script_path.relative_to(tutorial_dir)
            except ValueError:
                errors.append(f"{label}: invalid script path: {script}")
            else:
                if not script_path.is_file():
                    errors.append(f"{label}: script not found: {rel}")
    if 'format' in raw:
        fmt = raw.get('format')
        if fmt is not None and fmt not in VALID_LIVE_STATE_FORMATS:
            errors.append(f"{label}: format must be one of: json, text")


def validate(tutorial_dir):
    errors = []
    warnings = []
    tutorial_dir = Path(tutorial_dir).resolve()

    if not tutorial_dir.is_dir():
        return [f"not a directory: {tutorial_dir}"]

    # 1. multilab.json
    manifest_path = tutorial_dir / 'multilab.json'
    json_path = manifest_path
    manifest_name = json_path.name
    if not json_path.exists():
        errors.append("missing multilab.json")
        return errors

    try:
        cfg = json.loads(json_path.read_text(encoding='utf-8'))
    except json.JSONDecodeError as e:
        errors.append(f"{manifest_name}: invalid JSON: {e}")
        return errors

    # required top-level fields
    required_fields = ('schema_version', 'id', 'title', 'description', 'language', 'steps')
    for field in required_fields:
        if field not in cfg:
            errors.append(f"{manifest_name}: missing required field '{field}'")

    if 'version' in cfg:
        version = cfg.get('version')
        if not isinstance(version, str) or not version.strip():
            errors.append(f"{manifest_name}: version must be a non-empty string")
        elif version.strip() != version:
            warnings.append(f"{manifest_name}: version '{version}' has leading or trailing whitespace")

    if 'locale' in cfg:
        locale = cfg.get('locale')
        if not isinstance(locale, str) or not locale.strip():
            errors.append(f"{manifest_name}: locale must be a non-empty string")
        elif locale.strip() != locale:
            warnings.append(f"{manifest_name}: locale '{locale}' has leading or trailing whitespace")

    if 'language' in cfg:
        language = cfg.get('language')
        if not isinstance(language, str) or not language.strip():
            errors.append(f"{manifest_name}: language must be a non-empty string")
        elif language.strip() != language:
            warnings.append(f"{manifest_name}: language '{language}' has leading or trailing whitespace")
        elif language not in KNOWN_MONACO_LANGUAGE_HINTS:
            warnings.append(
                f"{manifest_name}: language '{language}' is not a known Monaco language id; "
                "the player falls back to plaintext unless shared/language.js maps its extensions"
            )

    if 'runtime_requirements' not in cfg:
        warnings.append(f"{manifest_name}: missing runtime_requirements")
    else:
        check_runtime_requirements(cfg.get('runtime_requirements'), manifest_name, warnings)

    check_panel_list(cfg.get('default_panels'), f"{manifest_name} default_panels", errors, warnings)
    package_panel_types = [
        kind for kind in declared_panel_types(cfg.get('default_panels'))
        if kind in PACKAGE_PANEL_TYPES
    ]

    # id should match directory name
    if cfg.get('id') and cfg['id'] != tutorial_dir.name:
        warnings.append(f"{manifest_name}: id '{cfg['id']}' does not match directory name '{tutorial_dir.name}'")

    steps = cfg.get('steps', [])
    if not steps:
        errors.append(f"{manifest_name}: steps array is empty")
        return errors

    # 2. each step
    steps_dir = tutorial_dir / 'steps'
    if not steps_dir.is_dir():
        errors.append("missing steps/ directory")
        return errors

    for i, step in enumerate(steps):
        step_id = step.get('id', f'<step {i}>')
        step_title = step.get('title', '')
        step_dir = steps_dir / step_id

        # step id naming
        if not STEP_ID_RE.match(str(step_id)):
            warnings.append(f"step '{step_id}': id should be semantic slug like '01-first-program', not bare number")

        # step directory exists
        if not step_dir.is_dir():
            errors.append(f"step '{step_id}': missing directory {step_dir.relative_to(tutorial_dir)}")
            continue

        # instructions.md
        instructions_path = step_dir / 'instructions.md'
        if not instructions_path.exists():
            errors.append(f"step '{step_id}': missing instructions.md")
        else:
            text = instructions_path.read_text(encoding='utf-8')
            check_no_emoji(text, f"step '{step_id}' instructions.md", errors)
            check_instruction_assets(text, step_dir, tutorial_dir, step_id, warnings)
            if len(text) > 3000:
                warnings.append(f"step '{step_id}': instructions.md is long ({len(text)} chars), consider splitting")

        # files/ directory (lecture/demo steps may omit it)
        files_dir = step_dir / 'files'
        if not files_dir.is_dir():
            if step.get('needs_edit', True) is not False:
                errors.append(f"step '{step_id}': missing files/ directory")
        elif not any(files_dir.iterdir()) and step.get('needs_edit', True) is not False:
            warnings.append(f"step '{step_id}': files/ directory is empty")

        # optional solution directory (complete workspace replacement)
        check_solution_dir(step, step_id, step_dir, files_dir, warnings, errors)

        # optional notebook file
        validate_notebook_file(step, step_id, files_dir, errors)

        # optional static preview page
        preview_dir = step_dir / 'preview'
        has_static_preview = (preview_dir / 'index.html').is_file()
        if preview_dir.exists():
            if not preview_dir.is_dir():
                errors.append(f"step '{step_id}': preview must be a directory")
            else:
                if not has_static_preview:
                    errors.append(f"step '{step_id}': preview/ requires index.html")
                for entry in sorted(preview_dir.rglob('*')):
                    if entry.is_symlink():
                        warnings.append(
                            f"step '{step_id}': preview resource '{entry.relative_to(preview_dir).as_posix()}' is a symlink"
                        )
                        continue
                    if not entry.is_file():
                        continue
                    rel = entry.relative_to(preview_dir).as_posix()
                    ext = entry.suffix.lower()
                    if ext not in PREVIEW_ASSET_EXTS:
                        warnings.append(
                            f"step '{step_id}': preview resource '{rel}' uses unsupported type '{ext or '(none)'}'"
                        )
                    if entry.stat().st_size > MAX_PREVIEW_ASSET_BYTES:
                        warnings.append(
                            f"step '{step_id}': preview resource '{rel}' exceeds "
                            f"{MAX_PREVIEW_ASSET_BYTES // (1024 * 1024)} MB"
                        )

        # step title
        if not step_title:
            warnings.append(f"step '{step_id}': missing title")

        # chain id naming
        chain = step.get('chain')
        if chain is not None and not CHAIN_ID_RE.match(str(chain)):
            warnings.append(f"step '{step_id}': chain should be lowercase slug like 'mini-shell'")

        inherit_mode = step.get('inherit_mode')
        if inherit_mode not in VALID_INHERIT_MODES:
            errors.append(f"step '{step_id}': inherit_mode must be one of {sorted(VALID_INHERIT_MODES)}")
        if inherit_mode in ('previous_save', 'overlay_template') and not chain:
            errors.append(f"step '{step_id}': inherit_mode '{inherit_mode}' requires chain")

        needs_edit = step.get('needs_edit', True)
        if needs_edit not in (True, False):
            errors.append(f"step '{step_id}': needs_edit must be a boolean")
        if needs_edit is False and chain:
            warnings.append(f"step '{step_id}': lecture/demo steps should stay out of chain")

        check_panel_list(step.get('panels'), f"step '{step_id}' panels", errors, warnings)
        if step.get('panels'):
            effective_panels = [
                kind for kind in declared_panel_types(step.get('panels'))
                if kind in PACKAGE_PANEL_TYPES
            ]
        else:
            effective_panels = package_panel_types

        validate_live_state(step, step_id, tutorial_dir, errors)
        if (
            step.get('live_state') is not None
            and effective_panels
            and 'web-preview' not in effective_panels
        ):
            warnings.append(
                f"step '{step_id}': declares live_state but this step's windows "
                "do not include web-preview"
            )

        commands = step.get('commands', [])
        has_notebook = bool(step.get('notebook_file'))
        if not isinstance(commands, list) or (not commands and not has_static_preview and not has_notebook):
            warnings.append(f"step '{step_id}': no commands declared")
        if not isinstance(commands, list):
            commands = []
        command_types = set()
        for j, command in enumerate(commands):
            label = f"step '{step_id}' command {j}"
            command_type = command.get('type')
            command_types.add(command_type)
            if command_type not in VALID_COMMAND_TYPES:
                errors.append(f"{label}: type must be one of {sorted(VALID_COMMAND_TYPES)}")
            script = command.get('script')
            script_path = resolve_package_path(tutorial_dir, script, label, errors)
            validate_script(script_path, label, cfg.get('language'), errors, warnings, command_type)

        if 'preview' in command_types and 'web-preview' not in effective_panels and effective_panels:
            warnings.append(
                f"step '{step_id}': has a preview command but this step's windows "
                "do not include web-preview"
            )
        if has_static_preview and 'web-preview' not in effective_panels and effective_panels:
            warnings.append(
                f"step '{step_id}': has preview/index.html but this step's windows "
                "do not include web-preview"
            )
        if has_static_preview and 'preview' in command_types:
            warnings.append(
                f"step '{step_id}': has both preview/ and a preview command; "
                "the command takes precedence over the static page "
                "(expected when captured HTML uses relative assets from preview/; otherwise remove one)"
            )
        if step.get('notebook_file') and 'notebook' not in effective_panels and effective_panels:
            warnings.append(
                f"step '{step_id}': has notebook_file but this step's windows "
                "do not include notebook"
            )
        if any(c.get('terminal') == 'interactive' for c in commands if isinstance(c, dict)) \
                and 'terminal' not in effective_panels and effective_panels:
            warnings.append(
                f"step '{step_id}': has an interactive command but this step's windows "
                "do not include terminal"
            )

        # check for old-style inline fields (migration check)
        for old_field in ('instructions', 'files', 'run_cmd'):
            if old_field in step:
                errors.append(f"step '{step_id}': found inline '{old_field}' in {manifest_name} — content should be in real files under steps/{step_id}/")

    return errors, warnings


def main():
    if len(sys.argv) != 2:
        print("Usage: python validate_tutorial.py <path-to-tutorial-dir>")
        sys.exit(2)

    result = validate(sys.argv[1])
    if isinstance(result, tuple):
        errors, warnings = result
    else:
        errors, warnings = result, []

    if warnings:
        print("=== Warnings ===")
        for w in warnings:
            print(f"  WARN: {w}")
        print()

    if errors:
        print("=== Errors ===")
        for e in errors:
            print(f"  FAIL: {e}")
        print(f"\n{len(errors)} error(s) found.")
        sys.exit(1)

    print("OK: tutorial structure is valid.")
    if warnings:
        print(f"({len(warnings)} warning(s))")
    sys.exit(0)


if __name__ == '__main__':
    main()
