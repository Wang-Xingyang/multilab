#!/bin/bash
set -u

if ! gcc validate.c -o /tmp/c-debug-validate-test -Wall 2>/tmp/c-debug-validate-err.txt; then
  echo "FAIL: 编译失败"
  cat /tmp/c-debug-validate-err.txt
  exit 1
fi

out=$(/tmp/c-debug-validate-test 2>&1)
if [ "$out" = "even = 3" ]; then
  echo "PASS: 偶数统计正确"
  exit 0
fi

printf 'FAIL: 期望 "even = 3"，实际输出 "%s"\n' "$out"
exit 1
