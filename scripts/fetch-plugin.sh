#!/bin/sh
# Fetch maplibre-gl-equaltiles (Unlicense, by yuiseki, now in dwg7) at a pinned commit into .cache/. It is not on npm.
set -e
REV=e950501548bd7313a3649a21c21496c713e75277
DIR=.cache/maplibre-gl-equaltiles
if [ ! -d "$DIR/.git" ]; then
  git clone -q https://github.com/dwg7/maplibre-gl-equaltiles.git "$DIR"
fi
git -C "$DIR" remote set-url origin https://github.com/dwg7/maplibre-gl-equaltiles.git # older clones have another address
git -C "$DIR" fetch -q origin "$REV" 2>/dev/null || git -C "$DIR" fetch -q origin
git -C "$DIR" checkout -q "$REV"
echo "plugin at $(git -C "$DIR" rev-parse --short HEAD)"
