#!/usr/bin/env bash
# CI: runs the built CLI the way CI can (no terminal). Run `npm run build` first.
set -eu
pw() { node bin/portwrangler.js "$@"; }
pw list
pw list --json | node -e "JSON.parse(require('fs').readFileSync(0, 'utf8'))"
# Without a terminal, the main command prints the list instead of opening the screen.
pw > /dev/null
# A free port: exit code 1 and a plain answer.
set +e; pw 1; code=$?; set -e; test "$code" -eq 1
pw clean --dry-run
pw run -- node -e "console.log('run works')" | grep -q 'run works'
