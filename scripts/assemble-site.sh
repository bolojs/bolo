#!/usr/bin/env bash
# Merge the landing, compat and docs builds into ./deploy (the Worker assets directory).
set -euo pipefail
cd "$(dirname "$0")/.."

rm -rf deploy
mkdir -p deploy/compat deploy/docs
cp -r apps/site/landing/dist/* deploy/
cp -r apps/site/compat/dist/* deploy/compat/
cp -r apps/site/docs/dist/* deploy/docs/
cp apps/site/_headers deploy/_headers
cp apps/site/_redirects deploy/_redirects
rm -f deploy/compat/_headers deploy/docs/_headers
