#!/bin/bash
# Installs a browser for the e2e workflow on a GitHub-hosted Ubuntu runner, with
# Xvfb, dbus and the libraries the browsers need.
# usage: sudo scripts/install-browser.sh <chrome|firefox> <stable|beta|unstable>

set -euo pipefail

BROWSER=$1
BVER=$2

DEPS="xvfb libgbm-dev libgbm1 libgtk-3-0t64 libnotify-dev libnss3 libxss1 libasound2t64 libxtst6 xauth \
  dbus dbus-x11 \
  libatk-bridge2.0-0t64 libcups2t64 libxcomposite1 libxdamage1 libxrandr2"

case "${BROWSER}" in
  chrome)
    wget -q -O /tmp/google-chrome.asc https://dl.google.com/linux/linux_signing_key.pub
    install -D -o root -g root -m 644 /tmp/google-chrome.asc /etc/apt/keyrings/google-chrome.asc
    echo "deb [signed-by=/etc/apt/keyrings/google-chrome.asc] https://dl.google.com/linux/chrome/deb/ stable main" \
      > /etc/apt/sources.list.d/google-chrome.list
    rm /tmp/google-chrome.asc

    apt-get update
    # shellcheck disable=SC2086
    apt-get install -y --no-install-recommends "google-chrome-${BVER}" ${DEPS}
    ;;
  firefox)
    if [ "${BVER}" = "stable" ]; then
      PRODUCT="firefox-latest-ssl"
    elif [ "${BVER}" = "beta" ]; then
      PRODUCT="firefox-beta-latest-ssl"
    elif [ "${BVER}" = "unstable" ]; then
      PRODUCT="firefox-nightly-latest-ssl"
    else
      echo "Unknown BVER: ${BVER}"
      exit 1
    fi
    FIREFOX_URL="https://download.mozilla.org/?product=${PRODUCT}&os=linux64&lang=en-US"
    ACTUAL_URL=$(curl -Ls -o /dev/null -w '%{url_effective}' "${FIREFOX_URL}")
    curl --silent --show-error --location --fail --retry 3 --output /tmp/firefox.tar "${ACTUAL_URL}"
    tar -xf /tmp/firefox.tar -C /opt
    rm -f /tmp/firefox.tar

    apt-get update
    # shellcheck disable=SC2086
    apt-get install -y --no-install-recommends ${DEPS} libdbus-glib-1-2 libdbus-1-3
    ;;
  *)
    echo "Unknown BROWSER: ${BROWSER}"
    exit 1
    ;;
esac
