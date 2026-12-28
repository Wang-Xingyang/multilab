#!/bin/bash
set -u

if ! grep -q 'greet.h' hello.c || ! grep -q 'greet(' hello.c; then
  echo "FAIL: hello.c 需要包含 greet.h 并调用 greet()"
  exit 1
fi

if ! grep -q 'void greet' greet.c; then
  echo "FAIL: greet.c 里还没有 greet 函数定义"
  exit 1
fi

if ! gcc hello.c greet.c -Iinclude -o /tmp/c-debug-multi-test -Wall 2>/tmp/c-debug-multi-err.txt; then
  echo "FAIL: 多文件工程编译失败"
  cat /tmp/c-debug-multi-err.txt
  exit 1
fi

out=$(/tmp/c-debug-multi-test 2>&1)
expected=$'Hello, C Lab!\nWelcome to C Lab.'
if [ "$out" = "$expected" ]; then
  echo "PASS: 多文件工程输出正确"
  exit 0
fi

printf 'FAIL: 多文件工程输出不符合预期:\n%s\n' "$out"
exit 1
