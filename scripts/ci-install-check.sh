#!/usr/bin/env bash
# CI: installs the packed package the way a user would (npx, then npm -g, from an empty
# npm cache) and runs it. Run `npm run build` first.
set -eu
TMP="${RUNNER_TEMP:-$(mktemp -d)}"
npm pack --ignore-scripts --silent --pack-destination "$TMP"
TGZ="$(ls "$TMP"/portwrangler-*.tgz)"
VERSION="$(node -p "require('./package.json').version")"
cd "$TMP"
export PORTWRANGLER_HOME="$TMP/pw-home"
# The same path as `npx portwrangler`, starting from an empty npm cache.
test "$(npx --yes --cache "$TMP/npm-cache" --package "$TGZ" -- portwrangler --version)" = "$VERSION"
npm install --global --prefix "$TMP/global" --cache "$TMP/npm-cache" "$TGZ"
PW="$TMP/global/bin/portwrangler"
test "$("$PW" --version)" = "$VERSION"
"$PW" list --json | node -e "JSON.parse(require('fs').readFileSync(0, 'utf8'))"
set +e; "$PW" 1; code=$?; set -e; test "$code" -eq 1
"$PW" clean --dry-run
# One package and nothing else came with it.
test ! -e "$TMP/global/lib/node_modules/portwrangler/node_modules"
