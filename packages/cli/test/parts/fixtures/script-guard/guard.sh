#!/bin/sh
# Φύλακας δοκιμής με δικό του πρόγραμμα: αρνείται ό,τι έχει σκρ (test guard that is a script: refuses what has σκρ).
input=$(cat)
case "$input" in
  *σκρ*) echo '{"action":"deny","reason":"όχι το σκρ"}' ;;
  *) echo '{"action":"allow","reason":"εντάξει"}' ;;
esac
