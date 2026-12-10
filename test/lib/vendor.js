'use strict';

// Browser-only: the relative fetch URL below requires a page origin, so this
// throws under Node's own fetch.

// GitHub Actions OIDC tokens are valid for only ~5 minutes; re-mint if the cached
// one is older than this so a multi-minute test run never signs requests with a
// stale token. 4 min leaves a 1-min margin before that ~5-min expiry.
const TOKEN_MAX_AGE_MS = 4 * 60 * 1000;

// Retries rate-limited calls with about 1, 2 and 4 s of backoff.
const MAX_ATTEMPTS = 4;

// Each spec file gets a fresh page (scripts/karma.js), re-evaluating this module,
// so a cached token can't be trusted as fresh on load -- always mint on first use.
let cachedToken = null;
let cachedTokenMintedAt = 0;
let cachedTokenPromise = null;

/**
 * Fetch a fresh vendor OIDC token from the local karma middleware, which mints
 * it server-side (where the runner's OIDC request credentials are available).
 * @returns {Promise<string>}
 */
async function mintVendorToken() {
  const response = await fetch('/mint-vendor-token');
  const { token, error } = await response.json();
  if (error) {
    throw new Error(`callVendor: failed to mint a fresh vendor token: ${error}`);
  }
  if (!token) {
    throw new Error('callVendor: /mint-vendor-token returned no token');
  }
  return token;
}

/**
 * @returns {Promise<string>} a vendor OIDC token no older than TOKEN_MAX_AGE_MS
 */
function getVendorToken() {
  if (cachedTokenPromise) {
    return cachedTokenPromise;
  }
  if (cachedToken && Date.now() - cachedTokenMintedAt <= TOKEN_MAX_AGE_MS) {
    return Promise.resolve(cachedToken);
  }
  // Cache the in-flight promise (not just the eventual token) so concurrent
  // callers awaiting a stale/missing token share one mint instead of racing
  // to mint their own.
  cachedTokenPromise = mintVendorToken().then(token => {
    cachedToken = token;
    cachedTokenMintedAt = Date.now();
    cachedTokenPromise = null;
    return token;
  }, error => {
    cachedTokenPromise = null;
    throw error;
  });
  return cachedTokenPromise;
}

/**
 * Call the credential vendor at VENDOR_URL, or the local karma middleware
 * (see test/lib/localvendor.js) when it's unset.
 * @param {string} action
 * @param {object} params
 * @returns {Promise<*>} the parsed JSON response body
 */
async function callVendor(action, params) {
  const vendorUrl = process.env.VENDOR_URL;

  const headers = { 'Content-Type': 'application/json' };
  if (vendorUrl) {
    headers.Authorization = `Bearer ${await getVendorToken()}`;
  }

  const body = JSON.stringify(Object.assign({ action }, params));

  for (let attempt = 1; ; attempt++) {
    // eslint-disable-next-line no-await-in-loop
    const response = await fetch(vendorUrl || '/vend-locally', {
      method: 'POST',
      headers,
      body
    });

    // eslint-disable-next-line no-await-in-loop
    const text = await response.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      throw new Error(`callVendor: non-JSON response from vendor: ${text}`);
    }

    if (response.ok) {
      return parsed;
    }
    if (attempt < MAX_ATTEMPTS && isRateLimited(response, parsed)) {
      // Jitter so shards limited together don't retry together.
      // eslint-disable-next-line no-await-in-loop
      await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** (attempt - 1) * (0.5 + Math.random())));
      continue;
    }
    throw new Error(`callVendor: ${action} failed (${response.status}): ${parsed.error || JSON.stringify(parsed)}`);
  }
}

// The deployed vendor sends a 500 "Too Many Requests"; the local one passes 429 through.
function isRateLimited(response, parsed) {
  return response.status === 429 || parsed.error === 'Too Many Requests';
}

module.exports = callVendor;
