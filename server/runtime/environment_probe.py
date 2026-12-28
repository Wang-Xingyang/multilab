#!/usr/bin/env python3
"""Discover Python interpreters available on the connected lab.

Runs with the lab's Python standard library only and prints one JSON document
listing system python3, conda environments, and Jupyter kernelspec Python
interpreters. No package is installed and no network access is performed.
"""

import glob
import json
import os
import shutil
import subprocess
import sys

PROBE_TIMEOUT = 5

ENV_INFO_SCRIPT = (
    "import json, sys\n"
    "try:\n"
    "    import importlib.util as util\n"
    "    print(json.dumps({\n"
    "        'version': '.'.join(str(part) for part in sys.version_info[:3]),\n"
    "        'ipykernel': util.find_spec('ipykernel') is not None,\n"
    "        'jupyter_client': util.find_spec('jupyter_client') is not None,\n"
    "    }))\n"
    "except Exception:\n"
    "    print(json.dumps({'version': '', 'ipykernel': False, 'jupyter_client': False}))\n"
)


def run(args, timeout=PROBE_TIMEOUT):
    try:
        proc = subprocess.run(
            args,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            stdin=subprocess.DEVNULL,
            timeout=timeout,
            text=True,
        )
        return proc.returncode, proc.stdout
    except Exception:
        return 1, ''


def executable(path):
    return bool(path) and os.path.isfile(path) and os.access(path, os.X_OK)


def interpreter_info(python):
    if not executable(python):
        return None
    code, out = run([python, '-c', ENV_INFO_SCRIPT])
    if code != 0:
        return None
    lines = [line for line in out.splitlines() if line.strip()]
    try:
        data = json.loads(lines[-1]) if lines else {}
    except Exception:
        data = {}
    return {
        'version': str(data.get('version') or ''),
        'ipykernel': bool(data.get('ipykernel')),
        'jupyter_client': bool(data.get('jupyter_client')),
    }


def find_conda():
    found = shutil.which('conda')
    if found:
        return found
    candidates = []
    for name in ('CONDA_EXE',):
        value = os.environ.get(name)
        if value:
            candidates.append(value)
    home = os.path.expanduser('~')
    candidates.extend([
        os.path.join(home, 'miniconda3', 'bin', 'conda'),
        os.path.join(home, 'anaconda3', 'bin', 'conda'),
        os.path.join(home, 'miniforge3', 'bin', 'conda'),
        os.path.join(home, 'mambaforge', 'bin', 'conda'),
        '/opt/conda/bin/conda',
    ])
    for candidate in candidates:
        if executable(candidate):
            return candidate
    return None


def conda_environments():
    conda = find_conda()
    if not conda:
        return []
    code, out = run([conda, 'env', 'list', '--json'], timeout=8)
    if code != 0:
        return []
    try:
        data = json.loads(out)
    except Exception:
        return []
    envs = data.get('envs') if isinstance(data, dict) else None
    if not isinstance(envs, list):
        return []
    result = []
    for raw in envs:
        env_dir = str(raw or '').strip()
        if not env_dir or not os.path.isdir(env_dir):
            continue
        env_dir = os.path.realpath(env_dir)
        base = os.path.basename(env_dir)
        name = base
        parent = os.path.dirname(env_dir)
        if os.path.basename(parent) == 'envs':
            name = base
        elif name in ('miniconda3', 'anaconda3', 'miniforge3', 'mambaforge'):
            name = 'base'
        python = os.path.join(env_dir, 'bin', 'python3')
        if not executable(python):
            python = os.path.join(env_dir, 'bin', 'python')
        if not executable(python):
            continue
        result.append({
            'key': 'conda:%s' % env_dir,
            'type': 'conda',
            'name': name,
            'python': python,
            'binDir': os.path.join(env_dir, 'bin'),
            'envDir': env_dir,
        })
    return result


def kernelspec_environments(conda_envs):
    roots = []
    home = os.path.expanduser('~')
    roots.extend([
        os.path.join(home, '.local', 'share', 'jupyter', 'kernels'),
        os.path.join(home, '.jupyter', 'kernels'),
        '/usr/local/share/jupyter/kernels',
        '/usr/share/jupyter/kernels',
    ])
    extra = os.environ.get('JUPYTER_PATH', '')
    for entry in extra.split(os.pathsep):
        entry = entry.strip()
        if entry:
            roots.append(os.path.join(entry, 'kernels'))
    for env in conda_envs:
        env_dir = env.get('envDir')
        if env_dir:
            roots.append(os.path.join(env_dir, 'share', 'jupyter', 'kernels'))
    seen_roots = set()
    result = []
    for root in roots:
        real_root = os.path.realpath(root) if os.path.exists(root) else root
        if real_root in seen_roots:
            continue
        seen_roots.add(real_root)
        for kernel_json in sorted(glob.glob(os.path.join(root, '*', 'kernel.json'))):
            try:
                with open(kernel_json, 'r', encoding='utf-8') as handle:
                    spec = json.load(handle)
            except Exception:
                continue
            argv = spec.get('argv') if isinstance(spec, dict) else None
            if not isinstance(argv, list) or not argv:
                continue
            first = str(argv[0] or '').strip()
            base = os.path.basename(first)
            if not (base == 'python' or base.startswith('python3') or base.startswith('python2')):
                continue
            if base in ('python', 'python3', 'python2') and not os.path.isabs(first):
                first = shutil.which(first) or ''
            if not executable(first):
                continue
            python = os.path.realpath(first)
            bin_dir = os.path.dirname(python)
            env_dir = None
            if os.path.basename(bin_dir) == 'bin':
                candidate = os.path.dirname(bin_dir)
                if os.path.isdir(candidate):
                    env_dir = candidate
            spec_name = os.path.basename(os.path.dirname(kernel_json))
            display_name = str(spec.get('display_name') or spec_name).strip() or spec_name
            result.append({
                'key': 'kernelspec:%s' % spec_name,
                'type': 'kernelspec',
                'name': display_name,
                'python': python,
                'binDir': bin_dir,
                'envDir': env_dir,
            })
    return result


def collect():
    candidates = []
    seen_python = set()

    def add(candidate, prefer=False):
        python = candidate.get('python')
        if not executable(python):
            return
        real_python = os.path.realpath(python)
        key = real_python
        if key in seen_python:
            if not prefer:
                return
            for existing in candidates:
                if existing.get('_real_python') == key:
                    return
        info = interpreter_info(real_python)
        if not info or not info.get('version'):
            return
        seen_python.add(key)
        candidates.append({
            **{k: v for k, v in candidate.items() if k != '_real_python'},
            'python': real_python,
            'version': info.get('version') or '',
            'ipykernel': bool(info.get('ipykernel')),
            'jupyter_client': bool(info.get('jupyter_client')),
            '_real_python': key,
        })

    system = shutil.which('python3')
    if system:
        add({
            'key': 'system:python3',
            'type': 'system',
            'name': 'python3',
            'python': system,
            'binDir': os.path.dirname(os.path.realpath(system)),
            'envDir': None,
        })

    active_venv = os.environ.get('VIRTUAL_ENV')
    if active_venv and os.path.isdir(active_venv):
        python = os.path.join(active_venv, 'bin', 'python3')
        if executable(python):
            add({
                'key': 'venv:%s' % os.path.realpath(active_venv),
                'type': 'venv',
                'name': os.path.basename(active_venv) or 'venv',
                'python': python,
                'binDir': os.path.join(active_venv, 'bin'),
                'envDir': os.path.realpath(active_venv),
            })

    conda_envs = conda_environments()
    for env in conda_envs:
        add(env)
    kernelspec_envs = kernelspec_environments(conda_envs)
    for env in kernelspec_envs:
        add(env)

    for candidate in candidates:
        candidate.pop('_real_python', None)
    return candidates


def main():
    try:
        environments = collect()
        print(json.dumps({'ok': True, 'environments': environments}, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({'ok': False, 'error': str(exc), 'environments': []}, ensure_ascii=False))


if __name__ == '__main__':
    main()
