#!/bin/bash
set -u

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

if ! out=$(MULTILAB_PREVIEW_DIR="$tmp" python3 render.py 2>/tmp/stress-render-err.txt); then
  echo "FAIL: render.py 运行失败"
  cat /tmp/stress-render-err.txt
  exit 1
fi

if ! echo "$out" | grep -q '^rows=4 total=100\.0$'; then
  printf 'FAIL: 期望 rows=4 total=100.0，实际输出:\n%s\n' "$out"
  exit 1
fi

if [ ! -s "$tmp/index.html" ] || ! grep -q 'total=100\.0' "$tmp/index.html"; then
  echo "FAIL: 预览侧 index.html 缺失或缺少汇总结果"
  exit 1
fi

echo "PASS: 行汇总输出与生成页面正确"
