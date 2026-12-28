#!/bin/bash
set -euo pipefail

if ! output=$(bash greet.sh 2>/tmp/welcome-lab-en-test.err); then
  echo "FAIL: greet.sh failed to run:" >&2
  cat /tmp/welcome-lab-en-test.err >&2
  exit 1
fi

if [ "$output" = "Hello, CHANGE_ME!" ]; then
  echo "FAIL: Change CHANGE_ME in greet.sh to your name, then click Check again." >&2
  exit 1
fi

if [[ "$output" =~ ^Hello,\ [^!]+\!$ ]]; then
  echo "PASS: The script printed $output"
  exit 0
fi

echo "FAIL: Expected output like Hello, <name>!, got: $output" >&2
exit 1
