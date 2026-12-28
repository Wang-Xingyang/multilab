#!/bin/bash
set -u

if ! out=$(python3 stats.py 2>/tmp/stress-range-err.txt); then
  echo "FAIL: stats.py 运行失败"
  cat /tmp/stress-range-err.txt
  exit 1
fi

if echo "$out" | grep -q '^count=5 mean=30\.0 range=40\.0$'; then
  echo "PASS: 平均值与极差计算正确"
  exit 0
fi

printf 'FAIL: 期望 count=5 mean=30.0 range=40.0，实际输出:\n%s\n' "$out"
exit 1
