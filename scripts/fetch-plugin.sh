#!/bin/sh
# Fetch maplibre-gl-equaltiles (MIT, yuiseki) at a pinned commit into .cache/. It is not on npm.
set -e
REV=f78f77fc5872dfcaf0047e3de85992b16b2f96d1
DIR=.cache/maplibre-gl-equaltiles
if [ ! -d "$DIR/.git" ]; then
  git clone -q https://github.com/yuiseki/maplibre-gl-equaltiles.git "$DIR"
fi
git -C "$DIR" fetch -q origin "$REV" 2>/dev/null || git -C "$DIR" fetch -q origin
git -C "$DIR" checkout -q "$REV"
echo "plugin at $(git -C "$DIR" rev-parse --short HEAD)"
