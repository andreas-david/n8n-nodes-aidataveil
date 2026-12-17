#!/bin/sh
# Runs test/e2e/workflow.json in a real n8n against the mock API and prints the result of the last node.
# No real API key: the test credential holds a key that only the mock API accepts.
# n8n is installed once into a cache folder outside the project (about 1 GB). N8N_VERSION picks the version (the newest n8n needs Node 24).
set -eu
cd "$(dirname "$0")/../.."
PKG="$PWD"
N8N_VERSION="${N8N_VERSION:-1.123.110}"
DIR="${N8N_E2E_DIR:-$HOME/.cache/n8n-nodes-aidataveil-e2e-$N8N_VERSION}"

[ -x "$DIR/node_modules/.bin/n8n" ] || { mkdir -p "$DIR" && npm install --prefix "$DIR" "n8n@$N8N_VERSION" --no-audit --no-fund --loglevel=error >&2; }
npm run build >/dev/null 2>&1

HOME_DIR="$(mktemp -d)"
node test/mock-api.mjs 8787 >/dev/null &
MOCK=$!
trap 'kill $MOCK 2>/dev/null || true; rm -rf "$HOME_DIR"' EXIT
sleep 1

export N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS=false N8N_USER_FOLDER="$HOME_DIR" N8N_DIAGNOSTICS_ENABLED=false N8N_PERSONALIZATION_ENABLED=false N8N_VERSION_NOTIFICATIONS_ENABLED=false
export N8N_CUSTOM_EXTENSIONS="$PKG"
# Nodes loaded this way get the prefix CUSTOM instead of the package name
sed "s/n8n-nodes-aidataveil\./CUSTOM./g" test/e2e/workflow.json > "$HOME_DIR/workflow.json"

N8N="$DIR/node_modules/.bin/n8n"
"$N8N" import:credentials --input=test/e2e/cred-test.json >/dev/null
"$N8N" import:workflow --input="$HOME_DIR/workflow.json" >/dev/null
"$N8N" execute --id=wf1 --rawOutput
