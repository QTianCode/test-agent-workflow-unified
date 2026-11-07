#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

command -v python3 >/dev/null || { echo "python3 is required but was not found in PATH." >&2; exit 1; }
command -v node >/dev/null || { echo "node is required but was not found in PATH." >&2; exit 1; }
command -v npm >/dev/null || { echo "npm is required but was not found in PATH." >&2; exit 1; }
command -v pnpm >/dev/null || { echo "pnpm is required but was not found in PATH." >&2; exit 1; }

python3 - <<'PY'
import sys
if sys.version_info < (3, 10):
    raise SystemExit("Python 3.10 or newer is required.")
PY

python3 -m pip install --upgrade pip
python3 -m pip install -e '.[test]'

if [[ -f package-lock.json ]]; then
  npm ci
else
  npm install
fi
npm run playwright:install
pnpm --dir app/ui_automation install --frozen-lockfile
pnpm --dir app/ui_automation build

mkdir -p requirements
if [[ ! -f config.yaml ]]; then
  cp config.example.yaml config.yaml
  echo "Created config.yaml from config.example.yaml."
else
  echo "Preserved existing config.yaml; no overwrite performed."
fi

echo "Installation completed."
