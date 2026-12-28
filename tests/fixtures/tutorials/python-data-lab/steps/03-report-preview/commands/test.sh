#!/bin/bash
set -u

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

if ! MULTILAB_PREVIEW_DIR="$tmp" python3 report.py >/tmp/py-report-out.txt 2>/tmp/py-report-err.txt; then
  echo "FAIL: report.py 运行失败"
  cat /tmp/py-report-err.txt
  exit 1
fi

for name in index.html style.css app.js data.json scores.png; do
  if [ ! -s "$tmp/$name" ]; then
    echo "FAIL: 预览侧目录缺少 $name"
    ls -la "$tmp"
    exit 1
  fi
done

if ! grep -q 'style.css' "$tmp/index.html" || ! grep -q 'app.js' "$tmp/index.html" || ! grep -q 'scores.png' "$tmp/index.html"; then
  echo "FAIL: index.html 需要引用相对路径的 style.css、app.js 和 scores.png"
  exit 1
fi

if ! python3 - "$tmp/data.json" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], encoding="utf-8"))
assert data["mean"] == 82.0, data
assert data["highest"] == 94 and data["lowest"] == 68, data
assert len(data["rows"]) == 5, data
PY
then
  echo "FAIL: data.json 统计结果不正确"
  exit 1
fi

echo "PASS: 多文件预览产物齐全且统计数据正确"
