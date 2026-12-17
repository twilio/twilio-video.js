'use strict';

const assert = require('assert');
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('fs');
const { tmpdir } = require('os');
const Mocha = require('mocha');
const { join } = require('path');
const { pathToFileURL } = require('url');

const { bundleSpec, defineFromEnv } = require('../../../scripts/bundleintegration');

// ts-node compiles import() in this file to require(), which takes a path, not a URL.
// eslint-disable-next-line no-new-func
const importModule = new Function('url', 'return import(url);');

function count(text, needle) {
  return text.split(needle).length - 1;
}

describe('defineFromEnv', () => {
  it('defines only the variables the specs read, taking values from the given env', () => {
    const env = {
      ENVIRONMENT: 'stage',
      TOPOLOGY: 'group',
      VENDOR_URL: 'http://127.0.0.1:1234',
      VENDOR_TOKEN: 'vendor-secret',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'oidc-secret'
    };
    assert.deepStrictEqual(defineFromEnv(env), {
      'process.env.ECS_SERVER': 'undefined',
      'process.env.ENVIRONMENT': '"stage"',
      'process.env.WS_SERVER': 'undefined',
      'process.env.WS_SERVER_INSIGHTS': 'undefined',
      'process.env.LOG_LEVEL': 'undefined',
      'process.env.ENABLE_REST_API_TESTS': 'undefined',
      'process.env.TEST_STABILITY': 'undefined',
      'process.env.REGIONS': 'undefined',
      'process.env.TOPOLOGY': '"group"',
      'process.env.VENDOR_URL': '"http://127.0.0.1:1234"',
      'process.env.NODE_DEBUG': '""',
      'global': 'globalThis'
    });
  });
});

describe('bundleSpec', () => {
  const saved = {};
  let dir;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bundleintegration-'));
    ['ENVIRONMENT', 'VENDOR_TOKEN'].forEach(name => { saved[name] = process.env[name]; });
    process.env.ENVIRONMENT = 'bundle-env-marker';
    process.env.VENDOR_TOKEN = 'bundle-secret-marker';
  });

  afterEach(() => {
    Object.keys(saved).forEach(name => {
      if (saved[name] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = saved[name];
      }
    });
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes the bundle under outdir at the spec path relative to outbase, inlining only the named env vars', async () => {
    const outbase = join(dir, 'spec');
    const outdir = join(dir, 'out');
    mkdirSync(join(outbase, 'sub'), { recursive: true });
    const spec = join(outbase, 'sub', 'probe.js');
    // Reaching `https` checks the alias: esbuild can't resolve Node built-ins for the browser platform.
    writeFileSync(spec, [
      'const https = require("https");',
      'globalThis.probe = [process.env.ENVIRONMENT, process.env.VENDOR_TOKEN, typeof https.request];'
    ].join('\n'));

    const bundle = await bundleSpec(spec, outdir, outbase);

    assert.strictEqual(bundle, join(outdir, 'sub', 'probe.mjs'));
    const text = readFileSync(bundle, 'utf8');
    assert.strictEqual(count(text, 'bundle-secret-marker'), 0, 'VENDOR_TOKEN in bundle');
    assert.strictEqual(count(text, 'bundle-env-marker'), 1, 'ENVIRONMENT inlined');
  });

  it('marks the tests mocha\'s grep leaves out once the spec has defined them', async () => {
    const outbase = join(dir, 'spec');
    mkdirSync(outbase);
    const spec = join(outbase, 'probe.js');
    // Stands in for describe and it: adds a test to the page's mocha.
    writeFileSync(spec, [
      'const mocha = globalThis.window.mocha;',
      'mocha.suite.addTest(new mocha.Test("flaky (@unstable)", () => {}));'
    ].join('\n'));
    const mocha = new Mocha({ grep: '@unstable', invert: true });
    mocha.Test = Mocha.Test;
    // The unit suite defines a global window that later specs use.
    const savedWindow = globalThis.window;
    globalThis.window = { mocha };

    try {
      const bundle = await bundleSpec(spec, join(dir, 'out'), outbase);
      await importModule(pathToFileURL(bundle).href);
    } finally {
      globalThis.window = savedWindow;
    }

    assert.deepStrictEqual(mocha.suite.tests.map(test => [test.title, test.isPending()]), [['flaky (@unstable)', true]]);
  });
});
