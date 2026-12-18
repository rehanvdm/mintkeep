#!/usr/bin/env bash
# Makes the launch video, video/mintkeep-launch.mp4: app footage, frames, soundtrack, then one file. About 2 minutes.
# Needs ffmpeg and uv, on a Mac (aac_at). Change what it shows in timeline.js.
set -euo pipefail
cd "$(dirname "$0")/.."
if curl -so /dev/null localhost:5199; then echo "Port 5199 is in use. Stop that server first." >&2; exit 1; fi
node_modules/.bin/vite --config video/vite.config.ts --port 5199 --strictPort > /dev/null &
vite=$!
trap 'pkill -P $vite 2>/dev/null; kill $vite 2>/dev/null || true' EXIT # vite runs as a child of its launcher
until curl -so /dev/null localhost:5199; do kill -0 $vite || exit 1; sleep 0.2; done
rm -rf video/.out
bun video/capture.ts
bun video/render.ts
uv run video/soundtrack.py
ffmpeg -y -loglevel error -framerate 60 -i video/.out/frames/%05d.jpg -i video/.out/soundtrack.wav \
  -vf "scale=in_range=pc:in_color_matrix=bt601:out_range=tv:out_color_matrix=bt709:flags=bicubic+accurate_rnd+full_chroma_int,format=yuv420p" -color_range tv -colorspace bt709 -color_primaries bt709 -color_trc bt709 \
  -c:v libx264 -preset slow -crf 16 -af "volume=-0.3dB,aresample=192000,alimiter=limit=0.7:attack=2:release=60:level=false,aresample=48000,volume=0.25" -c:a aac_at -b:a 256k -shortest -movflags +faststart \
  video/mintkeep-launch.mp4
