#!/bin/sh
# Point this package at a connectome-host: node_modules -> the host's, so
# the package resolves the exact @animalabs/* copies that host runs (the
# extension contract in connectome-host's src/extensions.ts), and `.host`
# records the host for the integration tests.
#   scripts/link-host.sh /path/to/connectome-host
# The host is a checkout (with its own node_modules) or an installed
# release (…/node_modules/@animalabs/connectome-host, see released-host.sh).
set -e
host="$(cd "${1:?usage: scripts/link-host.sh <connectome-host dir>}" && pwd)"
here="$(cd "$(dirname "$0")/.." && pwd)"
if [ -d "$host/node_modules/@animalabs/agent-framework" ]; then nm="$host/node_modules"
elif [ -d "$host/../../@animalabs/agent-framework" ]; then nm="$(cd "$host/../.." && pwd)"
else echo "no node_modules with @animalabs/agent-framework for $host (run bun install there)"; exit 1; fi
rm -f "$here/node_modules"
ln -s "$nm" "$here/node_modules"
printf '%s\n' "$host" > "$here/.host"
echo "node_modules -> $nm; host $host"
