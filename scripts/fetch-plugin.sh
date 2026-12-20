#!/bin/sh
# Fetch maplibre-gl-equaltiles (MIT, yuiseki) at a pinned commit into .cache/. It is not on npm.
set -e
REV=24e2fccb6f0f3487d88d5a7127e3e9b80143a2fb
DIR=.cache/maplibre-gl-equaltiles
if [ ! -d "$DIR/.git" ]; then
  git clone -q https://github.com/yuiseki/maplibre-gl-equaltiles.git "$DIR"
fi
git -C "$DIR" fetch -q origin "$REV" 2>/dev/null || true
git -C "$DIR" checkout -q "$REV"
echo "plugin at $(git -C "$DIR" rev-parse --short HEAD)"
