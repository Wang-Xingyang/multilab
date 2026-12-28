#!/bin/bash
set -euo pipefail

if ! output=$(bash greet.sh 2>/tmp/welcome-lab-zh-hans-test.err); then
  echo "FAIL: greet.sh 运行失败:" >&2
  cat /tmp/welcome-lab-zh-hans-test.err >&2
  exit 1
fi

if [ "$output" = "Hello, CHANGE_ME!" ]; then
  echo "FAIL: 请把 greet.sh 里的 CHANGE_ME 改成你的名字，再点检查。" >&2
  exit 1
fi

if [[ "$output" =~ ^Hello,\ [^!]+\!$ ]]; then
  echo "PASS: 脚本输出了 $output"
  exit 0
fi

echo "FAIL: 输出应类似 Hello, <名字>!，实际输出: $output" >&2
exit 1
