# First-time setup, saves, and tutorial packages

The first time you use MultiLab, start the service, pick a tutorial, and connect a lab machine as needed. Offline, you can read tutorials and static preview pages. Only Run and Check need a lab machine.

## First-time checklist

| Item | Default or action |
| --- | --- |
| Start the service | Run `npm install` and `npm start` in `server/`, then open `http://localhost:3000`. |
| Connect a lab machine | The first launch starts offline and read-only. Create a local lab machine or connect a remote lab machine in the **Environment** popover in the top bar. |
| Prepare tools | The player only probes tools and never installs them. This tutorial only needs `bash`. Prepare other tools on the lab machine. |
| Tutorial directory | Reads `builtin-tutorials/` by default, which contains `welcome-lab-zh-hans` and `welcome-lab-en`. |
| Data directory | Progress, step saves, and imported tutorial packages are stored in `.multilab-data/`. |
| Remote access | Listens on `127.0.0.1` only and has no authentication by default. Use an SSH tunnel for remote access. |
| Interface preferences | Switch light and dark themes in the top bar, and switch language or view license and About information in the brand menu. |

## Tutorial sources

<div class="md-card-grid">
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">Default</span><strong>Built-in tutorial directory</strong></div>
<p>Reads the repository's <code>builtin-tutorials/</code> by default. No extra setup is needed.</p>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">Custom</span><strong>Custom tutorial directory</strong></div>
<p>Edit <code>TUTORIALS_DIR</code> in <code>server/.env</code> and restart the service. Each subdirectory under the directory pointed to by <code>TUTORIALS_DIR</code> that contains <code>multilab.json</code> appears in the tutorial selector.</p>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">Share</span><strong>Import a tutorial package</strong></div>
<p>Click "Import package" at the bottom of the tutorial selector and choose a <code>.mlab</code> archive. Imported packages are stored in <code>.multilab-data/packages/</code>.</p>
</div>
</div>

Relative paths resolve from `server/`, and absolute paths also work. `RUNTIME_STATE_DIR`, `PACKAGE_LIBRARY_DIR`, `HOST`, and `PORT` are configured in the same file.

## Using other people's tutorial packages safely

<div class="md-callout">
<p><strong>Review scripts before importing.</strong> A <code>.mlab</code> is a zip archive. Run, check, and preview scripts inside execute as the lab machine user with no sandbox isolation and may contain malicious code.</p>
</div>

- Check which files the command scripts declared in `multilab.json` point to.
- Check whether command scripts and step templates delete files, modify the system, install software, access the network, or read sensitive paths.
- When unsure, try them in a virtual machine, container, or throwaway account first.

If you find anything suspicious, do not run it. Redo and Solution do not undo system changes made by commands. Back up important data first.

## Progress and saves

- **Step saves.** Edited files are stored per tutorial and step in `.multilab-data/saves/`. Packages from different sources are stored separately.
- **Inherit mode.** **Template mode** uses only this step's step template. **Previous-save mode** reuses the save from the previous step in the same save chain. **Overlay-template mode** starts from the previous step's save and adds missing files from this step's template without overwriting existing files.
- **Progress popover.** View step status, export or import a `.mlab-save` progress package, or clear progress for the current tutorial. Exporting a backup first is recommended before clearing.
- **Redo and Solution.** For a single step, use **Redo** to restore the initial template, or **Solution** to replace files with the reference solution.

## Next

- Step 4 walks you through editing, running, and checking a shell script.
- To write or package your own tutorials, see `docs/` in the repository. If a tool is missing, install it on the lab machine as prompted by the environment popover.
