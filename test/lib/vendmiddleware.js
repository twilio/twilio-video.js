/* eslint no-process-env:0 */
'use strict';

const vendLocally = require('./localvendor');

/**
 * Mint a fresh vendor OIDC token on demand, so the browser-side test suite never
 * runs on a single token past GitHub Actions' ~5 minute OIDC token lifetime.
 * Falls back to VENDOR_TOKEN as-is when no runner OIDC request token is present
 * (local runs with DISABLE_OIDC_CHECK=true).
 * @returns {Promise<string>}
 */
async function mintVendorToken() {
  const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  if (!requestToken || !requestUrl) {
    return process.env.VENDOR_TOKEN;
  }
  const audience = encodeURIComponent(process.env.VENDOR_AUDIENCE);
  const response = await fetch(`${requestUrl}&audience=${audience}`, {
    headers: { Authorization: `bearer ${requestToken}` }
  });
  if (!response.ok) {
    throw new Error(`OIDC token request failed: ${response.status}`);
  }
  const body = await response.json();
  return body.value;
}

// Rejects DNS-rebinding requests, which arrive same-origin under a foreign Host.
function hasLocalHostHeader(request) {
  return /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(request.headers.host);
}

function createMintVendorTokenMiddleware() {
  return function(request, response, next) {
    if (request.url !== '/mint-vendor-token') {
      next();
      return;
    }
    if (!hasLocalHostHeader(request)) {
      response.writeHead(403, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: 'mintVendorToken: expected a localhost Host header' }));
      return;
    }
    mintVendorToken().then(token => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ token }));
    }, error => {
      response.writeHead(500, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: error.message }));
    });
  };
}

/**
 * Serve vending requests from local credentials when VENDOR_URL is unset.
 * JSON-only, so cross-origin pages hit a CORS preflight this route never grants.
 */
function createVendLocallyMiddleware() {
  return function(request, response, next) {
    if (request.url !== '/vend-locally') {
      next();
      return;
    }
    const respond = (status, body) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (!hasLocalHostHeader(request)) {
      respond(403, { error: 'localVendor: expected a localhost Host header' });
      return;
    }
    if (request.method !== 'POST' || request.headers['content-type'] !== 'application/json') {
      respond(415, { error: 'localVendor: expected a JSON POST' });
      return;
    }
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      Promise.resolve().then(() => {
        const { action, ...params } = JSON.parse(Buffer.concat(chunks).toString());
        return vendLocally(action, params);
      }).then(({ status, body }) => respond(status, body), error => respond(500, { error: error.message }));
    });
  };
}

module.exports = { createMintVendorTokenMiddleware, createVendLocallyMiddleware };
