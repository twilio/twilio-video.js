#!/bin/bash
# Runs the Docker network specs (test/integration/spec/docker) for the e2e
# workflow. Karma runs in an Ubuntu container, so that the specs can disconnect
# it from its networks and degrade its network without touching the runner's.
# Expects node_modules and es5 to be built on the host, and the same
# environment variables as the e2e integration tests.
# usage: BROWSER=<chrome|firefox> BVER=<stable|beta|unstable> scripts/run-network-tests.sh

set -euo pipefail

NETWORK=twilio-video-network-tests
NODE_VERSION=$(node --version)

# NOTE: The DockerProxyServer reconnects the container to the networks it
# started on, so it starts on a network of its own.
docker network inspect "${NETWORK}" >/dev/null 2>&1 || docker network create "${NETWORK}" >/dev/null

SUMMARY_ARGS=()
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  SUMMARY_ARGS=(-v "${GITHUB_STEP_SUMMARY}:${GITHUB_STEP_SUMMARY}" -e GITHUB_STEP_SUMMARY)
fi

docker run --rm \
  --platform linux/amd64 \
  --network "${NETWORK}" \
  --cap-add NET_ADMIN \
  --cap-add NET_RAW \
  --shm-size=2g \
  -v "${PWD}:/opt/app" \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -w /opt/app \
  -e NODE_VERSION="${NODE_VERSION}" \
  -e REQUIRE_DOCKER_PROXY=true \
  -e BROWSER -e BVER -e CI -e ENVIRONMENT -e TOPOLOGY -e TEST_STABILITY -e TEST_RETRIES -e TEST_FILES \
  -e VENDOR_URL -e VENDOR_AUDIENCE -e ACTIONS_ID_TOKEN_REQUEST_TOKEN -e ACTIONS_ID_TOKEN_REQUEST_URL \
  -e ACCOUNT_SID -e API_KEY_SID -e API_KEY_SECRET \
  ${SUMMARY_ARGS[@]+"${SUMMARY_ARGS[@]}"} \
  ubuntu:24.04 \
  bash -c '
    set -euo pipefail
    export DEBIAN_FRONTEND=noninteractive
    # NOTE: An Ubuntu mirror can list a package version before it serves it, so
    # each step retries; both run apt-get update first, which can pick another mirror.
    retry() {
      for attempt in 1 2; do
        "$@" && return
        echo "Attempt ${attempt} failed, retrying in 30 s: $*" >&2
        sleep 30
      done
      "$@"
    }
    install_tools() {
      apt-get update -qq
      apt-get install -y -qq --no-install-recommends \
        sudo iproute2 iptables ca-certificates curl wget xz-utils bzip2 >/dev/null
    }
    retry install_tools
    retry ./scripts/install-browser.sh "${BROWSER}" "${BVER}" >/dev/null
    curl --silent --show-error --fail --location \
      "https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-linux-x64.tar.xz" | tar -xJ -C /opt
    export PATH="/opt/node-${NODE_VERSION}-linux-x64/bin:${PATH}"
    if [ "${BROWSER}" = chrome ]; then
      export CHROME_BIN="/usr/bin/google-chrome-${BVER}"
    else
      export FIREFOX_BIN=/opt/firefox/firefox
    fi
    node ./scripts/karma.js karma/integration.conf.js
  '
