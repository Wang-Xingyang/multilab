#!/bin/bash
set -u

if ! gcc hello.c -o /tmp/c-debug-hello-test -Wall 2>/tmp/c-debug-hello-err.txt; then
  echo "FAIL: 编译失败"
  cat /tmp/c-debug-hello-err.txt
  exit 1
fi

out=$(/tmp/c-debug-hello-test 2>&1)
if [ "$out" = "Hello, C Lab!" ]; then
  echo "PASS: 输出与预期一致"
  exit 0
fi

printf 'FAIL: 期望输出 "Hello, C Lab!"，实际输出 "%s"\n' "$out"
exit 1
