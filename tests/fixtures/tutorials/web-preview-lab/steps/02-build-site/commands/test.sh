#!/bin/bash
set -u

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

if ! MULTILAB_PREVIEW_DIR="$tmp" node generate.mjs >/tmp/web-build-out.txt 2>/tmp/web-build-err.txt; then
  echo "FAIL: generate.mjs 运行失败"
  cat /tmp/web-build-err.txt
  exit 1
fi

for name in index.html assets/style.css assets/app.js data.json logo.svg; do
  if [ ! -s "$tmp/$name" ]; then
    echo "FAIL: 生成目录缺少 $name"
    find "$tmp" -maxdepth 3 -type f
    exit 1
  fi
done

if ! grep -q 'MultiLab 发布清单' "$tmp/index.html"; then
  echo "FAIL: index.html 中的 {{TITLE}} 没有替换为 data.json 的标题"
  exit 1
fi

if ! grep -q 'assets/style.css' "$tmp/index.html" || ! grep -q 'assets/app.js' "$tmp/index.html"; then
  echo "FAIL: index.html 需要引用 assets/style.css 和 assets/app.js"
  exit 1
fi

if ! grep -q 'data.json' "$tmp/assets/app.js" || ! grep -q '<svg' "$tmp/logo.svg"; then
  echo "FAIL: app.js 或 logo.svg 内容不正确"
  exit 1
fi

echo "PASS: 生成站点文件齐全且相对路径正确"
