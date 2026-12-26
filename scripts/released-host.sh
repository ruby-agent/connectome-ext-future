#!/bin/sh
# Install a released connectome-host from npm (with its released
# @animalabs/* dependencies) plus the type packages the typecheck needs,
# into <dir>, and link this package to it.
#   scripts/released-host.sh <dir> [version]
set -e
dir="${1:?usage: scripts/released-host.sh <dir> [version]}"; version="${2:-latest}"
here="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$dir"
[ -f "$dir/package.json" ] || echo '{ "name": "released-connectome-host", "private": true }' > "$dir/package.json"
(cd "$dir" && npm install --no-audit --no-fund --ignore-scripts "@animalabs/connectome-host@$version" typescript @types/bun @types/node)
"$here/scripts/link-host.sh" "$dir/node_modules/@animalabs/connectome-host"
