#!/bin/bash
set -u

if ! out=$(node render.mjs 2>/tmp/web-report-err.txt); then
  echo "FAIL: render.mjs 运行失败"
  cat /tmp/web-report-err.txt
  exit 1
fi

first=$(printf '%s\n' "$out" | head -n 1)
if [ "$first" != "MULTILAB_PREVIEW_HTML" ]; then
  echo "FAIL: 输出的第一行必须是 MULTILAB_PREVIEW_HTML，实际为: $first"
  exit 1
fi

for needle in '预览访问事件报告' 'theme-demo.json' '<table>' '静态预览'; do
  if ! printf '%s' "$out" | grep -q "$needle"; then
    echo "FAIL: 捕获 HTML 缺少内容: $needle"
    exit 1
  fi
done

echo "PASS: 捕获 HTML 标记与报告内容正确"
