#!/usr/bin/env sh
# Re-encode the hero sequence (spec §4.4) and cut the shared stills.
# Bump the v2 folder name on any re-encode: it is the cache-buster for the immutable headers.
# The JPEG source was removed after encoding: restore it first with
#   git checkout 072dee3 -- public/hero-sequence
set -eu
cd "$(dirname "$0")/.."

SRC=public/hero-sequence/frame-%03d.jpg
D=public/seq/hero/v2/d
M=public/seq/hero/v2/m
mkdir -p "$D" "$M" public/stills

# Desktop: 113 frames, 1600x900, WebP q72.
ffmpeg -y -loglevel error -start_number 1 -i "$SRC" -vf scale=1600:-2 -c:v libwebp -quality 72 -compression_level 6 "$D/%04d.webp"
# Mobile: every second frame (57), 864x1080 centre crop, WebP q65.
ffmpeg -y -loglevel error -start_number 1 -i "$SRC" -vf "select='not(mod(n\,2))',crop=864:1080:(in_w-864)/2:0" -fps_mode vfr -c:v libwebp -quality 65 -compression_level 6 "$M/%04d.webp"

cp public/hero-sequence/frame-001.jpg public/stills/plan.jpg
cp public/hero-sequence/frame-113.jpg public/stills/world.jpg
# OG card: 1200x630 cover crop of the finished villa.
ffmpeg -y -loglevel error -i public/hero-sequence/frame-113.jpg -vf "scale=1200:-2,crop=1200:630" -q:v 3 public/stills/og.jpg

echo "desktop: $(ls "$D" | wc -l) frames, $(du -sh "$D" | cut -f1)"
echo "mobile:  $(ls "$M" | wc -l) frames, $(du -sh "$M" | cut -f1)"
