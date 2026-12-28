# <Step Title>

<Markdown instructions here. Use ## for sections, fenced code blocks for examples, lists for steps.>

Tag shell examples as `bash` so the player shows a copyable command block:

```bash
gcc /home/student/workspace/main.c -o /tmp/a.out -Wall && /tmp/a.out
```

Package-relative images (png/jpeg/gif/webp/bmp/svg) go under `assets/` or next to this file:

```markdown
![Workflow](assets/flow.svg)
```

Do not paste inline `<svg>` HTML into Markdown. Markdown HTML is sanitized and static; scripts, forms, iframes, and buttons are stripped. Use the sandboxed preview column for interactive HTML.

## 任务

<Describe what the learner should do.>

示例任务：把 `main.c` 的输出改为 `Hello, MultiLab!`，参考实现见 `solution/main.c`。
