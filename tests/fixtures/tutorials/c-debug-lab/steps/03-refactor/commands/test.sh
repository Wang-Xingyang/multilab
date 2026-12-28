#!/bin/bash
set -u

if ! grep -q 'print_greeting' hello.c; then
  echo "FAIL: hello.c 里还没有 print_greeting 函数"
  exit 1
fi

if ! gcc hello.c -o /tmp/c-debug-hello-test -Wall 2>/tmp/c-debug-hello-err.txt; then
  echo "FAIL: 编译失败"
  cat /tmp/c-debug-hello-err.txt
  exit 1
fi

out=$(/tmp/c-debug-hello-test 2>&1)
expected=$'Hello, C Lab!\nWelcome to C Lab.'
if [ "$out" = "$expected" ]; then
  echo "PASS: 重构后的函数输出正确"
  exit 0
fi

printf 'FAIL: 期望两行问候，实际输出:\n%s\n' "$out"
exit 1
