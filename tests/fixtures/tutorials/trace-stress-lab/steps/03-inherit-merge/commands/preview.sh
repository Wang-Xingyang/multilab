#!/bin/bash
set -e

if [ -z "${MULTILAB_PREVIEW_DIR:-}" ]; then
  echo "MULTILAB_PREVIEW_DIR is not set" >&2
  exit 1
fi

out=$(python3 stats.py)
mkdir -p "$MULTILAB_PREVIEW_DIR"
cat > "$MULTILAB_PREVIEW_DIR/index.html" <<HTML
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>统计摘要</title>
<style>
  body { margin: 0; padding: 16px; font: 13px/1.5 system-ui, sans-serif; background: var(--ml-bg, #14171d); color: var(--ml-text, #e6edf7); }
  pre { padding: 10px; border: 1px solid var(--ml-border, #2f3a4a); border-radius: 8px; background: var(--ml-surface, #1b2230); }
</style>
</head>
<body>
  <h1>统计摘要</h1>
  <pre>${out}</pre>
  <p>由预览命令生成</p>
</body>
</html>
HTML
