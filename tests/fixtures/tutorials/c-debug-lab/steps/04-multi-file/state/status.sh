#!/bin/bash
set -u

header=0
grep -q '#include "greet.h"' hello.c 2>/dev/null && header=1
call=0
grep -q 'greet("C Lab")' hello.c 2>/dev/null && call=1
defined=0
grep -q 'void greet' greet.c 2>/dev/null && defined=1

printf '{"header":%s,"call":%s,"defined":%s}\n' "$header" "$call" "$defined"
