# What is MultiLab

Many people learning with AI can only read text replies, look at generated web pages, or open a separate IDE to write code themselves. The experience is not very smooth.

MultiLab takes a different approach. It organizes teaching content as **tutorial packages** and plays them. In one interface you can read explanations, view interactive visual pages, write code, run code, and check results. After finishing a step, you can move straight on to the next one.

<div class="md-card-grid">
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">Content</span><strong>Tutorial package</strong></div>
<p>A tutorial package organizes content by steps. Each step includes instructions, starter files, code, and interactive pages. It can be a directory or packed into a <code>.mlab</code> file, which is really a zip archive that is easy to share.</p>
<div class="md-tags"><span class="md-tag">Step-by-step lessons</span><span class="md-tag">zip archive</span></div>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">Interface</span><strong>Player</strong></div>
<p>The player is a web app running on your computer. It shows steps, edits files, and saves progress. It has no execution environment and does not run code. It only sends commands and checks to the lab machine and displays the results.</p>
<div class="md-tags"><span class="md-tag">Unified player</span><span class="md-tag">Interface and progress</span></div>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">Execution</span><strong>Lab machine</strong></div>
<p>The lab machine is the machine that actually runs commands. You prepare the execution environment and toolchain yourself. You can use local Linux/WSL or connect to a remote machine over SSH. The player only probes tool versions and never installs anything.</p>
<div class="md-tags"><span class="md-tag">Real execution</span><span class="md-tag">Local or SSH</span></div>
</div>
</div>

<div class="md-callout">
<p>The tutorial package provides content, the player handles the interface and interaction, and the lab machine performs real execution.</p>
</div>

# How to use MultiLab

<div class="md-card-grid">
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">01</span><strong>Choose a tutorial</strong></div>
<p>Choose a tutorial package in the player and read the text explanations and interactive pages step by step.</p>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">02</span><strong>Edit and run</strong></div>
<p>Edit code in the editor, then click Run. The command is sent to the lab machine, and the terminal panel shows the output.</p>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">03</span><strong>Check and save</strong></div>
<p>Click Check. The check script runs on the lab machine, and the player shows whether it passed and saves your progress.</p>
</div>
</div>

Without a connected lab machine, you can read tutorials and static preview pages, but you cannot run commands or check your work. The player does not run tutorial code in the browser and does not install tools or create environments.

# Safety notes and disclaimer

<div class="md-callout">
<p>Scripts in a tutorial package run for real on the lab machine and may change the system or files. Only use them on machines you are allowed to operate and willing to accept the consequences of. You are responsible for the outcome.</p>
<p><strong>The lab machine has no sandbox.</strong> A local lab machine runs commands as your system user, and a remote lab machine runs them as the login user. Both may change the machine. Run unfamiliar tutorials in a virtual machine or container.</p>
<p><strong>Changes are not rolled back automatically.</strong> Redo and Solution only restore files in the lab machine workspace. They do not undo system changes made by commands that already ran. Back up important data first.</p>
<p><strong>Review other people's tutorial packages first.</strong> Run, check, and preview scripts all execute for real and may contain malicious code. Check them yourself or have AI review them before use, and do not run packages from unknown sources.</p>
<p><strong>The service has no authentication by default.</strong> It listens on <code>127.0.0.1</code> only. Do not expose it to the public internet, and use an SSH tunnel for remote access.</p>
<p><strong>License.</strong> MultiLab is provided under the MIT License on an "as is" basis, without warranty. See "About MultiLab" in the brand menu for details.</p>
</div>

## Next

<div class="md-callout">
<p>This tutorial is the built-in welcome tutorial in the repository. It only needs <code>bash</code> on the lab machine. Step 4 edits and runs a shell script.</p>
</div>

Step 2 introduces the interface, step 3 covers first-time setup, saves, and tutorial packages, and step 4 walks you through editing, running, and checking.
