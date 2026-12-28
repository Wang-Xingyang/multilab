#!/bin/bash
set -u

rows=0
total=0.0
if [ -f data/rows.csv ]; then
  read -r rows total < <(awk -F, '
    NF >= 2 && $2 ~ /^[[:space:]]*[0-9]+([.][0-9]+)?[[:space:]]*$/ {
      n += 1
      s += $2
    }
    END { printf "%d %.1f\n", n, s }
  ' data/rows.csv)
fi
todo=$(grep -c 'TODO' render.py 2>/dev/null || true)
if [ -z "$todo" ]; then
  todo=0
fi
ready=false
if [ "$todo" = "0" ] && [ "$rows" -gt 0 ] 2>/dev/null; then
  ready=true
fi
printf '{"rows":%s,"total":%s,"todo":%s,"ready":%s}\n' "$rows" "$total" "$todo" "$ready"
