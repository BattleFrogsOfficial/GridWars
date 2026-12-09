#!/bin/sh
# Opens the TV view full screen. Run from the desktop session (see README for autostart).
# Waits for the server, then launches Chromium in kiosk mode.
until curl -s -o /dev/null http://localhost:3000/tv; do sleep 1; done
BROWSER=$(command -v chromium-browser || command -v chromium)
exec "$BROWSER" --kiosk --noerrdialogs --disable-infobars --no-first-run \
  --autoplay-policy=no-user-gesture-required --check-for-update-interval=31536000 \
  "http://localhost:3000/tv${DUEL_QUERY:-${INKCAST_QUERY:-}}"
