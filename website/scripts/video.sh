#!/usr/bin/env bash
# Makes the website's copy of the launch video, and the pictures in Agents.astro from its footage. Run it again after video/make.sh. Needs ffmpeg.
set -euo pipefail
cd "$(dirname "$0")/.."
in=../video/mintkeep-launch.mp4
ffmpeg -y -loglevel error -i $in -c:v libx264 -preset veryslow -crf 28 -pix_fmt yuv420p \
  -x264-params colorprim=bt709:transfer=bt709:colormatrix=bt709:range=tv -c:a aac -b:a 128k -movflags +faststart public/launch.mp4
ffmpeg -y -loglevel error -ss 9.5 -i $in -frames:v 1 -vf scale=1600:-1 -q:v 4 public/launch-poster.jpg
# The footage is 2080x1380: the crops are width:height:x:y.
crop() { ffmpeg -y -loglevel error -i "../video/.out/app/$1.png" -vf "crop=$3" "src/assets/agent-$2.png"; }
crop setup setup 1276:576:594:262
crop grant-09 grant 1712:896:184:144
crop re-list remember 1276:302:594:1000
crop activity log 1276:766:594:262
ls -lh public/launch*
