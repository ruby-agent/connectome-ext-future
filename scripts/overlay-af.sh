#!/bin/sh
# Build a node_modules overlay: a host's node_modules with
# @animalabs/agent-framework swapped for another checkout (a seam branch),
# and point this package at it.
#   scripts/overlay-af.sh <connectome-host dir> <agent-framework dir> <overlay dir>
set -e
host="$(cd "${1:?host}" && pwd)"; af="$(cd "${2:?agent-framework}" && pwd)"; out="${3:?overlay dir}"
here="$(cd "$(dirname "$0")/.." && pwd)"
rm -rf "$out"; mkdir -p "$out/@animalabs"
for e in "$host"/node_modules/* "$host"/node_modules/.bin; do
  n="$(basename "$e")"; [ "$n" = "@animalabs" ] && continue
  ln -s "$e" "$out/$n"
done
for e in "$host"/node_modules/@animalabs/*; do ln -s "$e" "$out/@animalabs/$(basename "$e")"; done
rm "$out/@animalabs/agent-framework"; ln -s "$af" "$out/@animalabs/agent-framework"
rm -f "$here/node_modules"; ln -s "$(cd "$out" && pwd)" "$here/node_modules"
printf '%s\n' "$host" > "$here/.host"
echo "node_modules -> $out (agent-framework -> $af)"
