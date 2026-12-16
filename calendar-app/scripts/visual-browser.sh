#!/bin/sh
# Installs the Chromium that the pinned @playwright/test draws the visual
# baselines with, into the folder Playwright looks in (PLAYWRIGHT_BROWSERS_PATH,
# else its default cache). Run it from calendar-app/ after `pnpm install`, or as
# `pnpm test:visual:browser`. It does nothing when that build is already there.
#
# Playwright's own download host (cdn.playwright.dev) is not reachable from every
# network, such as a Claude Code cloud session. Its Chromium builds are Google's
# Chrome for Testing builds, so on Linux x64 this first fetches the same zip from
# Google's own host (storage.googleapis.com), and only falls back to
# `playwright install` when that fails or on any other platform.
set -eu

# What Playwright would install, and where: the headless shell is all the tests launch.
plan=$(pnpm exec playwright install --dry-run --only-shell chromium)
dir=$(printf '%s\n' "$plan" | sed -n 's/^ *Install location: *\(.*chromium_headless_shell-[0-9]*\)$/\1/p' | head -n 1)
url=$(printf '%s\n' "$plan" | grep -A 2 '^Chrome Headless Shell' | sed -n 's/^ *Download url: *//p' | head -n 1)
if [ -z "$dir" ] || [ -z "$url" ]; then
  echo "Could not tell which Chromium the pinned Playwright wants:" >&2
  printf '%s\n' "$plan" >&2
  exit 1
fi

if [ -f "$dir/INSTALLATION_COMPLETE" ]; then
  echo "Chromium for the visual tests is already in $dir"
  exit 0
fi

# https://cdn.playwright.dev/builds/cft/<version>/linux64/<zip> is Chrome for Testing's <version>/linux64/<zip>.
cft=$(printf '%s\n' "$url" | sed -n 's#^https://[^/]*/builds/cft/\([^/]*/linux64/[^/]*\.zip\)$#\1#p')
if [ "$(uname -s)-$(uname -m)" = "Linux-x86_64" ] && [ -n "$cft" ]; then
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  echo "Fetching Chrome for Testing $cft into $dir"
  if curl -fsSL --retry 3 -o "$tmp/shell.zip" "https://storage.googleapis.com/chrome-for-testing-public/$cft" \
    && unzip -q "$tmp/shell.zip" -d "$tmp/unzipped"; then
    rm -rf "$dir"
    mkdir -p "$(dirname "$dir")"
    mv "$tmp/unzipped" "$dir"
    touch "$dir/INSTALLATION_COMPLETE"
    echo "Installed $dir"
    exit 0
  fi
  echo "Chrome for Testing's host failed; trying Playwright's own." >&2
fi

pnpm exec playwright install --only-shell chromium
