#!/bin/bash
set -e
gcc -g -O0 /home/student/workspace/buggy.c -o /tmp/c-debug-buggy -Wall
/tmp/c-debug-buggy
