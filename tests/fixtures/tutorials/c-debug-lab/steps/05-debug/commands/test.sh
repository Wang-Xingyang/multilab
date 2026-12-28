#!/bin/bash
set -u

if ! gcc -g -O0 buggy.c -o /tmp/c-debug-buggy-test -Wall 2>/tmp/c-debug-buggy-err.txt; then
  echo "FAIL: 编译失败"
  cat /tmp/c-debug-buggy-err.txt
  exit 1
fi

out=$(/tmp/c-debug-buggy-test 2>&1)
if [ "$out" = "sum = 15" ]; then
  echo "PASS: 1 到 5 的和正确"
  exit 0
fi

printf 'FAIL: 期望 "sum = 15"，实际输出 "%s"\n' "$out"
exit 1
