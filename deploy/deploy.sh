#!/usr/bin/env bash
# Build the app for https://dev0027588.esri.com/agentic-experience/ and publish it.
#
# Each upload is its own release; /var/www/apps/agentic-experience, where nginx serves
# it from, is switched to it in one step, so a page never loads half of two builds.
# Hashed assets are kept across releases: a page opened before a deploy loads
# its chunks later (the map, a page first shown), and must still find them.
# The nginx block (deploy/nginx-agentic-experience.conf) lives in the VM's shared apps.conf, edited by hand;
# this checks it is still there.
#
# DEPLOY_HOST is an ssh destination (default `dev0027588`, a ~/.ssh/config alias).
set -euo pipefail

HOST="${DEPLOY_HOST:-dev0027588}"
BASE=/agentic-experience/
# The Portal app users sign in through (devext "AgenticAppClientID"); its redirect URIs must hold this site's callback.
CLIENT_ID="${APP_CLIENT_ID:-FF4YSXkAZ7kenbyC}"
RELEASES=/var/www/agentic-experience/releases
ASSETS=/var/www/agentic-experience/assets
ASSET_DAYS=30
LIVE=/var/www/apps/agentic-experience
KEEP=5
REPO="$(cd "$(dirname "$0")/.." && pwd)"
RELEASE="$(date +%Y%m%d-%H%M%S)-$(git -C "$REPO" rev-parse --short HEAD)"
[[ -z "$(git -C "$REPO" status --porcelain)" ]] || RELEASE="$RELEASE-dirty"

APP_BASE="$BASE" APP_CLIENT_ID="$CLIENT_ID" pnpm --dir "$REPO" build

DIST="$REPO/apps/app/dist"
ssh "$HOST" "mkdir -p $RELEASES $ASSETS"
# Never --delete here: earlier builds' chunks stay until no build has used them for ASSET_DAYS.
# rsync gives this build's files this build's time, so the ones still in use stay young.
rsync -az --chmod=Da+rx,Fa+r "$DIST/assets/" "$HOST:$ASSETS/"
rsync -az --delete --exclude /assets/ --chmod=Da+rx,Fa+r "$DIST/" "$HOST:$RELEASES/$RELEASE/"

ssh "$HOST" bash -s <<EOF
set -euo pipefail
if [[ -e $LIVE && ! -L $LIVE ]]; then echo "$LIVE is not a release link; not replacing it." >&2; exit 1; fi
# Releases made before the shared store held their own assets: keep those too.
for old in $RELEASES/*/assets; do if [[ -d \$old ]]; then cp -an \$old/. $ASSETS/; fi; done
find $ASSETS -type f -mtime +$ASSET_DAYS -delete
cp -al $ASSETS $RELEASES/$RELEASE/assets
ln -sfn $RELEASES/$RELEASE $LIVE.tmp && mv -T $LIVE.tmp $LIVE
ls -1dt $RELEASES/* | tail -n +$((KEEP + 1)) | xargs -r rm -rf
grep -q "location /agentic-experience/ " /etc/nginx/sites-available/apps.conf \
  || echo "WARNING: apps.conf has no /agentic-experience/ block add deploy/nginx-agentic-experience.conf to its HTTPS server, or reloading a page gives 404." >&2
EOF

echo "Deployed $RELEASE to https://dev0027588.esri.com$BASE"
