# Interface and basic controls

The MultiLab player interface consists of the top bar, the panel area, and the bottom bar. All actions happen in the same interface. Each step shows only the panels it needs. Lecture steps may show only the tutorial panel and preview panel, while exercise steps open the editor panel and terminal panel. The diagram in the preview panel marks each panel and button, and the following explains how they work together.

## Interface regions

<div class="md-card-grid md-card-stack">
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">Top bar</span><strong>Global entry points</strong></div>
<p>The top bar switches tutorial packages, shows progress and logs, connects the lab environment, switches the theme, opens the brand menu, and adjusts panels. The brand menu contains the interface language and About MultiLab.</p>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">Panel area</span><strong>Reading and editing</strong></div>
<p>The <strong>tutorial panel</strong> shows step instructions, the <strong>editor panel</strong> edits files and shows check results, the <strong>terminal panel</strong> runs commands and shows output, and the <strong>preview panel</strong> shows preview pages provided by the tutorial package. Tutorials that use Python notebooks also show the <strong>notebook panel</strong>. Panels can be shown or hidden per step, and you can drag dividers to resize them.</p>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">Bottom bar</span><strong>Steps and commands</strong></div>
<p>The left side of the bottom bar switches to the previous and next step and shows step progress. The right side provides Run, Check, Preview, Redo, and Solution buttons, plus an Interrupt button while a command is running. Buttons are disabled automatically based on the step type and lab machine state.</p>
</div>
</div>

# A typical learning flow

1. Choose a tutorial package in the **tutorial selector** in the top bar. The player opens the first step and shows the panels that step needs.
2. Read the tutorial panel to see what this step asks you to do. Use the panel layout button group or dividers to adjust the layout if needed.
3. Edit files in the editor panel, then click **Run** in the bottom bar and read the command output in the terminal panel.
4. Click **Check** in the bottom bar. The check script runs on the lab machine, and check results dock below the editor panel. When the check passes, the next step unlocks.
5. Click **Next step** to continue, or open the **Progress** popover in the top bar to see overall completion.

# Common controls

- **Panel layout button group.** The small panel layout button group on the right side of the top bar quickly shows or hides panels. Click its arrow to open the panel layout editor and change how panels are split and sized. Layout preferences are remembered separately for each tutorial.
- **Redo and Solution.** Redo restores the current step to its initial template. Solution replaces the files in the lab machine workspace with the reference solution. Both only affect files in the lab machine workspace.
- **Progress popover.** View each step's status, export or import a `.mlab-save` progress package, and clear progress for the current tutorial.
- **Environment popover.** Connect a local or remote lab machine and view the current tutorial's requirements, tool versions, and connection status.
- **Logs popover.** Records actions in this session such as opening tutorials, running commands, redoing steps, or using solutions. Useful for troubleshooting.
- **Theme and language.** The top-bar theme button switches between light and dark themes. The brand menu switches the interface language and opens About MultiLab.

<div class="md-callout">
<p>The diagram is drawn for an exercise step and includes the panels and common buttons used in this tutorial. Step 2 is a lecture step, so it shows only the tutorial panel and preview panel, and the bottom bar keeps only available buttons such as Preview. The editor panel and terminal panel open when you reach the exercise in step 4.</p>
</div>
