# Your first edit, run, and check

The editor panel has opened `greet.sh`. This is a small script that only needs `bash`.

## Task

1. Change `CHANGE_ME` in `greet.sh` to your name. It can be any non-empty text, but must not remain `CHANGE_ME`.
2. Click **Run** in the bottom bar. The player first saves the current step, then runs the equivalent of the following command in the terminal panel.

   ```bash
   bash /home/student/workspace/greet.sh
   ```

   The terminal panel shows `Hello, <your name>!`.
3. Click **Check** in the bottom bar. The player runs this step's check script to verify the output matches `Hello, <name>!` and `CHANGE_ME` is not kept. The result docks in **Check results** below the editor panel and also shows a pass or fail notification.
4. When the check passes, this step is complete and the welcome tutorial ends. You can switch to another tutorial package or import your own package as described in step 3.

<div class="md-callout">
<p><strong>Button unavailable?</strong> If Run or Check says that no lab machine is connected, open the <strong>Environment</strong> popover in the top bar and create or connect a local lab machine, or configure a remote lab machine. This tutorial only requires <code>bash</code> on the lab machine.</p>
</div>

## About step saves

- This step uses **template mode**. The first time the player makes this step editable, it creates a **step save** from this step's **step template** without other steps' edits.
- Your edits are saved to the current step's save. You can click **Redo** to rebuild the save from the initial template, or **Solution** to replace files in the lab machine workspace with the reference solution.
- After closing or refreshing the page, the player still restores this save when you open the same tutorial and step again. You can also export a `.mlab-save` progress package from the **Progress** popover as a backup.
