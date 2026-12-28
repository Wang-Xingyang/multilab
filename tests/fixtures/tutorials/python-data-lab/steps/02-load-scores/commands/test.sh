#!/bin/bash
set -u

if ! out=$(python3 scores.py 2>/tmp/py-data-err.txt); then
  echo "FAIL: scores.py 运行失败（检查是否选择了带 numpy/pandas 的 Python 环境）"
  cat /tmp/py-data-err.txt
  exit 1
fi

if echo "$out" | grep -q '^平均分: 82\.0$' && echo "$out" | grep -q '^解释器: '; then
  echo "PASS: 平均分与解释器信息正确"
  exit 0
fi

printf 'FAIL: 期望输出包含 "解释器: ..." 和 "平均分: 82.0"，实际输出:\n%s\n' "$out"
exit 1
