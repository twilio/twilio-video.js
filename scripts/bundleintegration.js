#!/usr/bin/env node
'use strict';

const { build } = require('esbuild');
const { join, relative, resolve: resolvePath } = require('path');
const { rmSync } = require('fs');

const root = join(__dirname, '..');
const defaultOutdir = join(root, 'test', 'integration', '.bundles');
const defaultOutbase = join(root, 'test', 'integration', 'spec');
const grepExcludedHelper = join(root, 'test', 'lib', 'grepexcluded.js');

// The variables test/env.js and test/lib/vendor.js read. Never define process.env
// as a whole: in CI it holds the vendor token and the OIDC request token.
const ENV_NAMES = [
  'ECS_SERVER',
  'ENVIRONMENT',
  'WS_SERVER',
  'WS_SERVER_INSIGHTS',
  'LOG_LEVEL',
  'ENABLE_REST_API_TESTS',
  'TEST_STABILITY',
  'REGIONS',
  'TOPOLOGY',
  'VENDOR_URL'
];

/**
 * Build the esbuild `define` map that inlines the named variables from `env`,
 * the way envify does for the Karma bundles.
 * @param {object} env - usually process.env
 * @returns {object}
 */
function defineFromEnv(env) {
  const define = {};
  ENV_NAMES.forEach(name => {
    define[`process.env.${name}`] = env[name] === undefined ? 'undefined' : JSON.stringify(env[name]);
  });
  // The npm util package reads process.env.NODE_DEBUG.
  define['process.env.NODE_DEBUG'] = '""';
  define.global = 'globalThis';
  return define;
}

/**
 * Bundle one spec file, with the es5/ and test/lib modules it requires, into one
 * ESM file that Web Test Runner can load. Bundle each spec on its own, so it shares
 * one module graph with es5/.
 * @param {string} spec - path of the spec file
 * @param {string} [outdir]
 * @param {string} [outbase] - the bundle keeps the spec's path relative to this folder
 * @returns {Promise<string>} the bundle's path
 */
async function bundleSpec(spec, outdir = defaultOutdir, outbase = defaultOutbase) {
  const outfile = join(outdir, relative(outbase, resolvePath(spec))).replace(/\.js$/, '.mjs');
  await build({
    absWorkingDir: root,
    // Web Test Runner counts each test mocha's grep (TEST_STABILITY) leaves out as
    // failed, so mark those as skipped once the spec has defined its tests.
    stdin: {
      contents: [
        `import ${JSON.stringify(resolvePath(spec))};`,
        `import { markGrepExcludedPending } from ${JSON.stringify(grepExcludedHelper)};`,
        'markGrepExcludedPending(window.mocha);'
      ].join('\n'),
      resolveDir: root
    },
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    sourcemap: 'inline',
    define: defineFromEnv(process.env),
    // For test/lib/post.js.
    alias: { https: 'https-browserify', http: 'stream-http' },
    logLevel: 'warning'
  });
  return outfile;
}

async function main() {
  if (!process.env.TEST_FILES) {
    console.error('Set TEST_FILES to the spec files to bundle, one per line.');
    process.exit(1);
  }
  rmSync(defaultOutdir, { recursive: true, force: true });
  const specs = process.env.TEST_FILES.split('\n').filter(Boolean);
  const bundles = await Promise.all(specs.map(spec => bundleSpec(spec)));
  console.log(bundles.join('\n'));
}

if (require.main === module) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { bundleSpec, defineFromEnv };
