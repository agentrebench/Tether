#!/bin/sh
# Requires macOS, the Samantha system voice and installed English speech assets.
# Audio comes exclusively from a temporary synthetic file, never the microphone.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d "${TMPDIR:-/tmp}/tether-dictation.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
clang -fobjc-arc -Wall -Wextra -Werror -fsanitize=address,undefined -fno-omit-frame-pointer \
  -framework AVFoundation -framework Foundation -framework Speech -framework CoreMedia \
  -Wl,-sectcreate,__TEXT,__info_plist,native/macos/Info.plist \
  native/tests/test_dictation.m -o "$tmp/check"
say -v Samantha -r 152 -o "$tmp/words.aiff" 'Please explain the changes in this folder. [[slnc 3800]]'
afconvert -f WAVE -d LEI16@24000 "$tmp/words.aiff" "$tmp/words.wav"
ASAN_OPTIONS=detect_leaks=0 "$tmp/check" "$tmp/words.wav"
