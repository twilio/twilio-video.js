'use strict';

const { DevServer, WebSocketsManager } = require('@web/dev-server-core');
const assert = require('assert');
const { EventEmitter } = require('events');
const http = require('http');
const { mkdtempSync, readFileSync, rmSync } = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');
const { pathToFileURL } = require('url');

const {
  createResultsReporter,
  fromConnect,
  loopbackGuard,
  loopbackUpgradeGuard,
  rewriteAssetPaths
} = require('../../../scripts/wtrconfig');

// ts-node compiles import() in this file to require(), which takes a path, not a URL.
// eslint-disable-next-line no-new-func
const importModule = new Function('url', 'return import(url);');

// The parts of a koa context the middlewares read and write.
function fakeContext({ remoteAddress = '127.0.0.1', host = 'localhost:8000', url = '/', secFetchSite } = {}) {
  const res = new EventEmitter();
  res.end = () => res.emit('finish');
  const headers = { host };
  if (secFetchSite) {
    headers['sec-fetch-site'] = secFetchSite;
  }
  return {
    req: { socket: { remoteAddress }, headers },
    res,
    path: url.split('?')[0],
    url,
    status: 404
  };
}

async function runGuard(options) {
  const ctx = fakeContext(options);
  let nextCalled = false;
  await loopbackGuard(ctx, () => { nextCalled = true; });
  return { nextCalled, status: ctx.status };
}

describe('loopbackGuard', () => {
  ['127.0.0.1', '::1', '::ffff:127.0.0.1'].forEach(remoteAddress => {
    it(`lets a request from ${remoteAddress} with a local Host through`, async () => {
      assert.deepStrictEqual(await runGuard({ remoteAddress }), { nextCalled: true, status: 404 });
    });
  });

  it('lets a request with Host 127.0.0.1 and a port through', async () => {
    assert.deepStrictEqual(await runGuard({ host: '127.0.0.1:8000' }), { nextCalled: true, status: 404 });
  });

  it('rejects a request that arrives on a non-loopback address', async () => {
    assert.deepStrictEqual(await runGuard({ remoteAddress: '192.168.1.20' }), { nextCalled: false, status: 403 });
  });

  ['localhost.example.com:8000', 'evillocalhost:8000', 'localhost:8000.evil.com'].forEach(host => {
    it(`rejects a loopback request with Host ${host}`, async () => {
      assert.deepStrictEqual(await runGuard({ host }), { nextCalled: false, status: 403 });
    });
  });

  ['same-origin', 'none'].forEach(secFetchSite => {
    it(`lets a request a browser marks Sec-Fetch-Site: ${secFetchSite} through`, async () => {
      assert.deepStrictEqual(await runGuard({ secFetchSite }), { nextCalled: true, status: 404 });
    });
  });

  ['cross-site', 'same-site'].forEach(secFetchSite => {
    it(`rejects a request a browser marks Sec-Fetch-Site: ${secFetchSite}`, async () => {
      assert.deepStrictEqual(await runGuard({ secFetchSite }), { nextCalled: false, status: 403 });
    });
  });

  it('rejects a request for a folder outside the root', async () => {
    assert.deepStrictEqual(await runGuard({ url: '/__wds-outside-root__/1/.ssh/id_rsa' }), { nextCalled: false, status: 403 });
  });
});

// Resolves with 101 when the web socket opens, or 'refused' when the server
// drops the connection.
function upgrade(port, headers) {
  return new Promise(resolve => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/wds',
      headers: {
        'Connection': 'Upgrade',
        'Upgrade': 'websocket',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version': '13',
        ...headers
      }
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode);
    });
    req.on('response', res => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', () => resolve('refused'));
    req.end();
  });
}

describe('loopbackUpgradeGuard', () => {
  let port;
  let server;

  // Like the dev server: its web socket listener is added before plugins start.
  beforeEach(done => {
    server = http.createServer();
    new WebSocketsManager(server); // eslint-disable-line no-new
    loopbackUpgradeGuard().serverStart({ server });
    server.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      done();
    });
  });

  afterEach(done => {
    server.closeAllConnections();
    server.close(done);
  });

  it('lets a loopback upgrade with a local Host and Origin through', async () => {
    assert.strictEqual(await upgrade(port, { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` }), 101);
  });

  it('refuses a loopback upgrade with a foreign Host', async () => {
    assert.strictEqual(await upgrade(port, { Host: 'evil.example' }), 'refused');
  });

  ['http://evil.example', 'http://localhost.evil.com', 'http://127.0.0.1.evil.com', 'null'].forEach(origin => {
    it(`refuses a loopback upgrade from a page with Origin ${origin}`, async () => {
      assert.strictEqual(await upgrade(port, { Host: `127.0.0.1:${port}`, Origin: origin }), 'refused');
    });
  });

  it('refuses an upgrade that arrives on a non-loopback address', () => {
    const fakeServer = new EventEmitter();
    loopbackUpgradeGuard().serverStart({ server: fakeServer });
    const socket = { destroyed: false, destroy() { this.destroyed = true; } };
    fakeServer.emit('upgrade', { socket: { remoteAddress: '192.168.1.20' }, headers: { host: '127.0.0.1:8000' } }, socket);
    assert.strictEqual(socket.destroyed, true);
  });
});

describe('web-test-runner.config.mjs', () => {
  const envNames = ['VENDOR_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_URL'];
  const saved = {};
  let port;
  let server;

  // Starts a dev server with the config's middleware and plugins, as WTR does.
  before(async () => {
    envNames.forEach(name => { saved[name] = process.env[name]; });
    delete process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
    delete process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
    // /mint-vendor-token answers with VENDOR_TOKEN when there is no OIDC request token.
    process.env.VENDOR_TOKEN = 'config-test-vendor-token';
    const { default: config } = await importModule(pathToFileURL(join(__dirname, '../../integration/web-test-runner.config.mjs')).href);
    const logger = { debug() {}, error() {}, logSyntaxError() {} };
    server = new DevServer({ ...config, rootDir: join(__dirname, '../../..'), port: 0 }, logger);
    await server.start();
    port = server.config.port;
  });

  after(async () => {
    await server.stop();
    envNames.forEach(name => {
      if (saved[name] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = saved[name];
      }
    });
  });

  it('refuses a request for the vendor token that a browser marks as cross-site', async () => {
    const { status, body } = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/mint-vendor-token', headers: { 'Sec-Fetch-Site': 'cross-site' } }, res => {
        let text = '';
        res.on('data', chunk => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body: text }));
      }).on('error', reject);
    });
    assert.strictEqual(body.includes('config-test-vendor-token'), false, 'vendor token in response');
    assert.strictEqual(status, 403);
  });

  it('refuses a WebSocket upgrade with a foreign Host', async () => {
    assert.strictEqual(await upgrade(port, { Host: 'evil.example' }), 'refused');
  });
});

describe('fromConnect', () => {
  it('leaves the response to a middleware that answers', async () => {
    const ctx = fakeContext();
    let nextCalled = false;
    await fromConnect((req, res) => setTimeout(() => res.end()))(ctx, () => { nextCalled = true; });
    assert.deepStrictEqual({ nextCalled, respond: ctx.respond }, { nextCalled: false, respond: false });
  });

  it('passes on to the next middleware when the middleware calls next', async () => {
    const ctx = fakeContext();
    let nextCalled = false;
    await fromConnect((req, res, next) => setTimeout(next))(ctx, () => { nextCalled = true; });
    assert.deepStrictEqual({ nextCalled, respond: ctx.respond }, { nextCalled: true, respond: undefined });
  });
});

describe('rewriteAssetPaths', () => {
  [
    ['/static/speech.m4a', '/test/static/speech.m4a'],
    ['/noisecancellation/good_rnnoise/rnnoise_sdk.mjs', '/test/assets/noisecancellation/good_rnnoise/rnnoise_sdk.mjs'],
    ['/test/integration/.bundles/connect.mjs', '/test/integration/.bundles/connect.mjs']
  ].forEach(([from, to]) => {
    it(`serves ${from} from ${to}`, async () => {
      const ctx = fakeContext({ url: from });
      await rewriteAssetPaths(ctx, () => {});
      assert.strictEqual(ctx.url, to);
    });
  });
});

describe('createResultsReporter', () => {
  let dir;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'wtrconfig-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function report(sessions) {
    const file = join(dir, 'results.json');
    createResultsReporter(file).onTestRunFinished({ sessions });
    return JSON.parse(readFileSync(file, 'utf8'));
  }

  it('counts a test that neither passed, was skipped nor failed with an error as not run', () => {
    // How WTR reports a test that never ran, such as one after a failed before hook.
    const results = report([{
      errors: [],
      testResults: {
        name: '',
        tests: [],
        suites: [{
          name: 'connect',
          tests: [
            { name: 'passes', passed: true, skipped: false },
            { name: 'is skipped', passed: false, skipped: true },
            { name: 'never runs', passed: false, skipped: false }
          ],
          suites: [{
            name: 'with a nested suite',
            tests: [{ name: 'fails', passed: false, skipped: false, error: { message: 'expected 1 to equal 2' } }],
            suites: []
          }]
        }]
      }
    }]);
    assert.deepStrictEqual(results, {
      passed: 1,
      failed: 1,
      skipped: 1,
      notRun: 1,
      sessionErrors: 0,
      failedNames: ['connect > with a nested suite > fails']
    });
  });

  it('names each session error, such as a failed hook, with its first stack frame', () => {
    const results = report([{
      errors: [
        {
          message: 'hook blew up',
          stack: 'Error: hook blew up\n    at Context.<anonymous> (test/integration/spec/connect.js:12:9)\n    at callFn (mocha.js:1:1)'
        },
        { message: 'after hook timed out' }
      ],
      testResults: { name: '', tests: [], suites: [] }
    }]);
    assert.deepStrictEqual(results, {
      passed: 0,
      failed: 0,
      skipped: 0,
      notRun: 0,
      sessionErrors: 2,
      failedNames: [
        'session error: hook blew up at Context.<anonymous> (test/integration/spec/connect.js:12:9)',
        'session error: after hook timed out'
      ]
    });
  });
});
