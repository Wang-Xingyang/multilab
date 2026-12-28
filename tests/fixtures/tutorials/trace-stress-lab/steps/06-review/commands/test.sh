#!/bin/bash
set -u

if ! out=$(python3 report.py 2>/tmp/stress-report-err.txt); then
  echo "FAIL: report.py 运行失败"
  cat /tmp/stress-report-err.txt
  exit 1
fi

if echo "$out" | grep -q '^report count=5 total=150\.0$'; then
  echo "PASS: 复盘报告正确"
  exit 0
fi

printf 'FAIL: 期望 report count=5 total=150.0，实际输出:\n%s\n' "$out"
exit 1
