#!/usr/bin/env bash
# `video/make.sh` makes the launch video, video/mintkeep-launch.mp4, from timeline.js. About 2 minutes.
# `video/make.sh ask log` makes those social clips, video/social-<clip>.mp4, from social.js. About 30 seconds each.
# Each one is app footage, frames, soundtrack, then one file. Needs ffmpeg and uv, on a Mac (aac_at).
set -euo pipefail
cd "$(dirname "$0")/.."
if curl -so /dev/null localhost:5199; then echo "Port 5199 is in use. Stop that server first." >&2; exit 1; fi
node_modules/.bin/vite --config video/vite.config.ts --port 5199 --strictPort > /dev/null &
vite=$!
trap 'pkill -P $vite 2>/dev/null; kill $vite 2>/dev/null || true' EXIT # vite runs as a child of its launcher
until curl -so /dev/null localhost:5199; do kill -0 $vite || exit 1; sleep 0.2; done

encode() { # the folder with the frames and the soundtrack, the file to make
  ffmpeg -y -loglevel error -framerate 60 -i "$1/frames/%05d.jpg" -i "$1/soundtrack.wav" \
    -vf "scale=in_range=pc:in_color_matrix=bt601:out_range=tv:out_color_matrix=bt709:flags=bicubic+accurate_rnd+full_chroma_int,format=yuv420p" -color_range tv -colorspace bt709 -color_primaries bt709 -color_trc bt709 \
    -c:v libx264 -preset slow -crf 16 -af "volume=-0.3dB,aresample=192000,alimiter=limit=0.7:attack=2:release=60:level=false,aresample=48000,volume=0.25" -c:a aac_at -b:a 256k -shortest -movflags +faststart \
    "$2"
}

rm -rf video/.out/app
bun video/capture.ts
if [ $# = 0 ]; then
  rm -rf video/.out/frames
  bun video/render.ts
  uv run video/soundtrack.py
  encode video/.out video/mintkeep-launch.mp4
else
  rm -rf video/.out/social
  SOCIAL=1 bun video/capture.ts
  for clip in "$@"; do
    rm -rf "video/.out/$clip"
    CLIP=$clip bun video/render.ts
    uv run video/soundtrack.py "$clip"
    encode "video/.out/$clip" "video/social-$clip.mp4"
  done
fi
