#!/usr/bin/env bash
# twin/shoot.sh <name> <view> [W,H] [ms] [extra-query]  → /tmp/twin/<name>.png from the local preview (dev build)
mkdir -p /tmp/twin
prof=$(mktemp -d /tmp/twin-ff-XXXX)
timeout 45 firefox --headless -no-remote -profile "$prof" --screenshot "/tmp/twin/$1.png" --window-size="${3:-1440,900}" "http://localhost:${PORT:-4600}/?view=$2&shot=${4:-2500}${5:+&$5}" >/dev/null 2>&1
rm -rf "$prof"
