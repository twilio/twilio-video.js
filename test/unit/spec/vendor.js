'use strict';

const assert = require('assert');
const sinon = require('sinon');

describe('callVendor', () => {
  let callVendor;
  let fetchStub;

  function fakeResponse(status, body) {
    return {
      ok: status >= 200 && status < 300,
      status,
      text: () => Promise.resolve(body),
      json: () => Promise.resolve(JSON.parse(body))
    };
  }

  beforeEach(() => {
    fetchStub = sinon.stub(global, 'fetch');
    fetchStub.withArgs('/mint-vendor-token').resolves(fakeResponse(200, JSON.stringify({ token: 'fake-oidc-token' })));

    delete require.cache[require.resolve('../../lib/vendor')];
    delete require.cache[require.resolve('../../env')];
    process.env.VENDOR_URL = 'http://127.0.0.1/vend';
    process.env.ACCOUNT_SID = 'ACxxx';
    process.env.API_KEY_SID = 'SKxxx';
    callVendor = require('../../lib/vendor');
  });

  afterEach(() => {
    fetchStub.restore();
    delete process.env.VENDOR_URL;
    delete process.env.ACCOUNT_SID;
    delete process.env.API_KEY_SID;
  });

  it('POSTs the action and params as a JSON body to VENDOR_URL with a Bearer Authorization header', async () => {
    fetchStub.withArgs('http://127.0.0.1/vend').resolves(fakeResponse(200, JSON.stringify({ token: 'fake-jwt' })));

    const result = await callVendor('mint-token', { identity: 'Alice' });
    assert.equal(result.token, 'fake-jwt');

    const [url, config] = fetchStub.withArgs('http://127.0.0.1/vend').firstCall.args;
    assert.equal(url, 'http://127.0.0.1/vend');
    assert.equal(config.method, 'POST');
    assert.equal(config.headers.Authorization, 'Bearer fake-oidc-token');
    assert.equal(config.headers['Content-Type'], 'application/json');

    const body = JSON.parse(config.body);
    assert.deepStrictEqual(body, { action: 'mint-token', identity: 'Alice' });
  });

  it('rejects when the Function returns a non-2xx status', async () => {
    fetchStub.withArgs('http://127.0.0.1/vend').resolves(fakeResponse(401, JSON.stringify({ error: 'invalid OIDC claim' })));

    await assert.rejects(callVendor('mint-token', { identity: 'Alice' }), /invalid OIDC claim/);
  });

  it('POSTs to the local vending middleware, without minting a vendor token, when VENDOR_URL is not set', async () => {
    delete process.env.VENDOR_URL;
    delete require.cache[require.resolve('../../lib/vendor')];
    const callVendorLocal = require('../../lib/vendor');
    fetchStub.withArgs('/vend-locally').resolves(fakeResponse(200, JSON.stringify({ token: 'local-jwt' })));

    const result = await callVendorLocal('mint-token', { identity: 'Alice' });
    assert.equal(result.token, 'local-jwt');

    const [, config] = fetchStub.withArgs('/vend-locally').firstCall.args;
    assert.equal(config.method, 'POST');
    assert.equal(config.headers.Authorization, undefined);
    assert.equal(config.headers['Content-Type'], 'application/json');
    assert.deepStrictEqual(JSON.parse(config.body), { action: 'mint-token', identity: 'Alice' });
    assert.equal(fetchStub.withArgs('/mint-vendor-token').callCount, 0);
  });

  it('rejects when minting a vendor token fails', async () => {
    fetchStub.withArgs('/mint-vendor-token').resolves(fakeResponse(500, JSON.stringify({ error: 'no runner OIDC token available' })));

    await assert.rejects(callVendor('mint-token', { identity: 'Alice' }), /no runner OIDC token available/);
  });

  describe('when the vendor is rate limited', () => {
    const vendorUrl = 'http://127.0.0.1/vend';
    const vendorRateLimited = () => fakeResponse(500, JSON.stringify({ error: 'Too Many Requests' }));
    const restRateLimited = () => fakeResponse(429, JSON.stringify({ code: 20429, message: 'Too Many Requests', status: 429 }));
    let clock;

    beforeEach(() => {
      clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date', 'setTimeout'] });
    });

    afterEach(() => {
      clock.restore();
    });

    // Advance the fake clock in steps, letting pending fetches settle between them.
    async function advance(ms) {
      for (let elapsed = 0; elapsed < ms; elapsed += 100) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise(resolve => setImmediate(resolve));
        clock.tick(100);
      }
      await new Promise(resolve => setImmediate(resolve));
    }

    it('retries after a backoff and resolves with the next response', async () => {
      fetchStub.withArgs(vendorUrl)
        .onFirstCall().resolves(vendorRateLimited())
        .onSecondCall().resolves(fakeResponse(200, JSON.stringify({ sid: 'RM123' })));

      const result = callVendor('create-room', { name: 'room' });
      await advance(400);
      assert.equal(fetchStub.withArgs(vendorUrl).callCount, 1);
      await advance(30000);

      assert.deepStrictEqual(await result, { sid: 'RM123' });
      assert.equal(fetchStub.withArgs(vendorUrl).callCount, 2);
    });

    it('retries a 429 from the REST API', async () => {
      fetchStub.withArgs(vendorUrl)
        .onFirstCall().resolves(restRateLimited())
        .onSecondCall().resolves(fakeResponse(200, JSON.stringify({ sid: 'RM123' })));

      const result = callVendor('create-room', { name: 'room' });
      await advance(30000);

      assert.deepStrictEqual(await result, { sid: 'RM123' });
    });

    it('rejects with the rate-limit error after 4 attempts', async () => {
      fetchStub.withArgs(vendorUrl).callsFake(() => Promise.resolve(vendorRateLimited()));

      const result = assert.rejects(callVendor('complete-room', { nameOrSid: 'RM123' }), /complete-room failed \(500\): Too Many Requests/);
      await advance(30000);
      await result;

      assert.equal(fetchStub.withArgs(vendorUrl).callCount, 4);
    });

    it('does not retry other errors', async () => {
      fetchStub.withArgs(vendorUrl).resolves(fakeResponse(500, JSON.stringify({ error: 'The requested resource /v1/Rooms/RM123 was not found' })));

      const result = assert.rejects(callVendor('complete-room', { nameOrSid: 'RM123' }), /was not found/);
      await advance(30000);
      await result;

      assert.equal(fetchStub.withArgs(vendorUrl).callCount, 1);
    });
  });

  describe('token refresh', () => {
    let clock;

    beforeEach(() => {
      clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
      fetchStub.withArgs('http://127.0.0.1/vend').resolves(fakeResponse(200, JSON.stringify({ token: 'fake-jwt' })));
    });

    afterEach(() => {
      clock.restore();
    });

    it('reuses the cached token for calls made within its max age', async () => {
      await callVendor('mint-token', { identity: 'Alice' });
      clock.tick(60 * 1000);
      await callVendor('mint-token', { identity: 'Bob' });

      assert.equal(fetchStub.withArgs('/mint-vendor-token').callCount, 1);
    });

    it('mints a fresh token once the cached one exceeds its max age', async () => {
      fetchStub.withArgs('/mint-vendor-token').onSecondCall().resolves(fakeResponse(200, JSON.stringify({ token: 'refreshed-token' })));

      await callVendor('mint-token', { identity: 'Alice' });
      clock.tick(5 * 60 * 1000);
      await callVendor('mint-token', { identity: 'Bob' });

      const vendorCalls = fetchStub.withArgs('http://127.0.0.1/vend').getCalls();
      assert.equal(vendorCalls[0].args[1].headers.Authorization, 'Bearer fake-oidc-token');
      assert.equal(vendorCalls[1].args[1].headers.Authorization, 'Bearer refreshed-token');
    });

    it('mints only once when called concurrently with no cached token', async () => {
      await Promise.all([
        callVendor('mint-token', { identity: 'Alice' }),
        callVendor('mint-token', { identity: 'Bob' }),
        callVendor('mint-token', { identity: 'Charlie' })
      ]);

      assert.equal(fetchStub.withArgs('/mint-vendor-token').callCount, 1);
    });
  });
});
