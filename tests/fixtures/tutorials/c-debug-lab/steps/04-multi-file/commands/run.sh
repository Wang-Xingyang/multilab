#!/bin/bash
set -e
gcc /home/student/workspace/hello.c /home/student/workspace/greet.c -I/home/student/workspace/include -o /tmp/c-debug-multi -Wall
/tmp/c-debug-multi
