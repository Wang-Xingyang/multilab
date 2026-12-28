#!/bin/bash
set -e

gcc /home/student/workspace/hello.c /home/student/workspace/greet.c -I/home/student/workspace/include -o /tmp/c-debug-preview -Wall
out=$(/tmp/c-debug-preview 2>&1)

files=$(find /home/student/workspace -maxdepth 2 -type f \( -name '*.c' -o -name '*.h' \) -printf '%P\n' | sort | tr '\n' ' ')
cat <<EOF
MultiLab C 多文件构建摘要
源文件: ${files}
输出:
${out}
EOF
