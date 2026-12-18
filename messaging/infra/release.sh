#!/usr/bin/env bash
# Builds the API from messaging/api, uploads it and installs it on the server.
#   bash messaging/infra/release.sh            build, upload, install, restart
#   bash messaging/infra/release.sh --restart  only restart (after settings.sh)
source "$(dirname "$0")/common.sh"
bucket=$(out ReleaseBucket)
if [ "${1:-}" = "--restart" ]; then on_server "systemctl restart messaging-api && sleep 3 && systemctl is-active messaging-api"; exit; fi
if [ -n "$(git -C "$ROOT" status --porcelain -- messaging/api)" ]; then
    say "messaging/api has changes that aren't committed. Commit them first, so the release is exactly the commit it is named after."
    exit 1
fi
build=$(mktemp -d); trap 'rm -rf "$build"' EXIT
( cd "$ROOT/messaging/api" && npx tsc -p . --noEmit false --outDir "$build/app" --rootDir src )
rm -f "$build"/app/selftest*.js
cp "$ROOT/messaging/api/package.json" "$ROOT/messaging/api/package-lock.json" "$build/app/"
key="releases/$(date -u +%Y%m%dT%H%M%SZ)-$(git -C "$ROOT" rev-parse --short HEAD).tar.gz"
tar -czf "$build/release.tar.gz" -C "$build/app" .
aws_ s3 cp "$build/release.tar.gz" "s3://$bucket/$key" --only-show-errors
say "Uploaded $key; installing on the server..."
sum=$(shasum -a 256 "$build/release.tar.gz" | cut -d' ' -f1)
on_server "/opt/messaging/install-release.sh $bucket $key $sum && sleep 3 && systemctl is-active messaging-api"
