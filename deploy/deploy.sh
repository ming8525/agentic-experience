#!/usr/bin/env bash
# Build the app for https://dev0027588.esri.com/agenticapp/ and publish it.
#
# Each upload is its own release; /var/www/apps/agenticapp, where nginx serves
# it from, is switched to it in one step, so a page never loads half of two builds.
# The nginx block (deploy/nginx-agenticapp.conf) lives in the Jenkins-managed apps.conf;
# this checks it is still there.
#
# DEPLOY_HOST is an ssh destination (default `dev0027588`, a ~/.ssh/config alias).
set -euo pipefail

HOST="${DEPLOY_HOST:-dev0027588}"
BASE=/agenticapp/
# The Portal app users sign in through (devext "AgenticAppClientID"); its redirect URIs must hold this site's callback.
CLIENT_ID="${APP_CLIENT_ID:-FF4YSXkAZ7kenbyC}"
RELEASES=/var/www/agenticapp/releases
LIVE=/var/www/apps/agenticapp
KEEP=5
REPO="$(cd "$(dirname "$0")/.." && pwd)"
RELEASE="$(date +%Y%m%d-%H%M%S)-$(git -C "$REPO" rev-parse --short HEAD)"
[[ -z "$(git -C "$REPO" status --porcelain)" ]] || RELEASE="$RELEASE-dirty"

APP_BASE="$BASE" APP_CLIENT_ID="$CLIENT_ID" pnpm --dir "$REPO" build

ssh "$HOST" "mkdir -p $RELEASES"
rsync -az --delete --chmod=Da+rx,Fa+r "$REPO/apps/app/dist/" "$HOST:$RELEASES/$RELEASE/"

ssh "$HOST" bash -s <<EOF
set -euo pipefail
if [[ -e $LIVE && ! -L $LIVE ]]; then echo "$LIVE is not a release link; not replacing it." >&2; exit 1; fi
ln -sfn $RELEASES/$RELEASE $LIVE.tmp && mv -T $LIVE.tmp $LIVE
ls -1dt $RELEASES/* | tail -n +$((KEEP + 1)) | xargs -r rm -rf
grep -q "location /agenticapp/ " /etc/nginx/sites-available/apps.conf \
  || echo "WARNING: apps.conf has no /agenticapp/ block (Jenkins may have replaced it): add deploy/nginx-agenticapp.conf, or reloading a page gives 404." >&2
EOF

echo "Deployed $RELEASE to https://dev0027588.esri.com$BASE"
