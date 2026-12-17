#!/bin/sh
# Builds the Windows packages on Linux without installing Wine: the project is copied into a container
# (nothing from the host is mounted) and the finished files are copied back to dist/.
set -eu
cd "$(dirname "$0")/.."
IMAGE=docker.io/electronuserland/builder:wine
NAME=tsunami-build-win-$$
trap 'podman rm -f "$NAME" >/dev/null 2>&1 || true' EXIT
node scripts/fetch-whisper.js win
tar -c --exclude=./dist --exclude=./.git --exclude=./vendor/whisper/linux . |
  podman run -i --name "$NAME" "$IMAGE" sh -c 'mkdir /build && cd /build && tar -x --no-same-owner && npm run build:win && mkdir /out && cp dist/*.exe dist/*.zip /out/'
mkdir -p dist
podman cp "$NAME":/out/. dist/
