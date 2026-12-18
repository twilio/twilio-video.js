#!/usr/bin/env node
'use strict';

// Checks runWtrFile's result for each fixture in test/integration/fixtures/.
// Needs BROWSER.

const { join } = require('path');

const { bundleSpec } = require('./bundleintegration');
const { runWtrFile } = require('./wtrrunfile');

const fixtures = join(__dirname, '..', 'test', 'integration', 'fixtures');
const outdir = join(__dirname, '..', 'test', 'integration', '.bundles', 'fixtures');

const cases = [
  { file: 'hookbefore.js', fails: true },
  { file: 'hookafter.js', fails: true },
  { file: 'stability.js', stability: 'stable', fails: false },
  { file: 'stability.js', stability: 'unstable', fails: false }
];

async function main() {
  const unexpected = [];
  for (const { file, stability, fails } of cases) {
    // Read by bundleSpec.
    if (stability) {
      process.env.TEST_STABILITY = stability;
    } else {
      delete process.env.TEST_STABILITY;
    }
    const name = stability ? `${file} (TEST_STABILITY=${stability})` : file;
    // eslint-disable-next-line no-await-in-loop
    const { exitCode, failures } = await runWtrFile(join(fixtures, file), {
      bundleSpec: spec => bundleSpec(spec, outdir, fixtures)
    });
    const asExpected = fails
      ? exitCode === 1 && failures.some(failure => failure.startsWith('session error:'))
      : exitCode === 0;
    if (!asExpected) {
      unexpected.push(`${name}: exit code ${exitCode}, failures ${JSON.stringify(failures)}`);
    }
  }
  if (unexpected.length) {
    console.log(`Fixtures with unexpected results:\n${unexpected.join('\n')}`);
    process.exit(1);
  }
  console.log('All fixtures gave the expected results.');
}

main();
