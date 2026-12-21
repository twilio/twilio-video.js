'use strict';

const childProcess = require('child_process');
const { mkdtempSync, readFileSync, rmSync } = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');

const bundleIntegration = require('./bundleintegration');

const root = join(__dirname, '..');
const config = join('test', 'integration', 'web-test-runner.config.mjs');
const wtrBin = join(root, 'node_modules', '.bin', 'web-test-runner');

// Reaches the drivers and browsers in WTR's group, but not Safari: safaridriver
// starts it outside the group.
function killGroup(pid) {
  if (pid === undefined) {
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch (error) {
    // macOS gives EPERM when the group's processes have exited but aren't reaped.
    if (error.code !== 'ESRCH' && error.code !== 'EPERM') {
      throw error;
    }
  }
}

function failuresFor({ spawnError, code, signal }, reportFile) {
  if (spawnError) {
    return [`spawn error: ${spawnError.message}`];
  }
  if (code === null) {
    return [`Web Test Runner exited by ${signal}`];
  }
  let report;
  try {
    report = JSON.parse(readFileSync(reportFile, 'utf8'));
  } catch (error) {
    return [`no results report: ${error.message}`];
  }
  const failures = Array.isArray(report.failedNames) ? report.failedNames.slice() : [];
  if (report.passed + report.failed + report.skipped === 0) {
    return failures.concat('no test ran');
  }
  if (report.notRun > 0) {
    failures.push(`tests not run: ${report.notRun}`);
  }
  return failures;
}

/**
 * Run one spec file under Web Test Runner, the way scripts/karma.js runs one under
 * Karma. WTR runs in its own process group, killed when WTR or this process exits
 * and on SIGINT, SIGTERM or SIGHUP, which then exit this process with 130.
 *
 * The result comes from the results report, not WTR's exit code.
 * @param {string} file - path of the spec file
 * @param {object} [deps] - `spawn` and `bundleSpec`, replaceable in tests
 * @returns {Promise<{exitCode: number, failures: string[]}>} `failures` says why
 *   the file failed
 */
async function runWtrFile(file, { spawn = childProcess.spawn, bundleSpec = bundleIntegration.bundleSpec } = {}) {
  let bundle;
  try {
    bundle = await bundleSpec(file);
  } catch (error) {
    console.log('Failed for file:', file);
    return { exitCode: 1, failures: [`bundle error: ${error.message}`] };
  }

  const reportDir = mkdtempSync(join(tmpdir(), 'wtr-results-'));
  const reportFile = join(reportDir, 'results.json');
  const child = spawn(wtrBin, ['--config', config, bundle], {
    cwd: root,
    // The terminal's signals don't reach the new group, hence the handlers below.
    detached: true,
    stdio: 'inherit',
    env: Object.assign({}, process.env, { WTR_RESULTS_FILE: reportFile })
  });

  const cleanUp = () => {
    killGroup(child.pid);
    rmSync(reportDir, { recursive: true, force: true });
  };
  const onSignal = () => {
    cleanUp();
    process.exit(130);
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  signals.forEach(signal => process.on(signal, onSignal));
  process.on('exit', cleanUp);

  // A child that can't start emits 'error', not 'exit'.
  const outcome = await new Promise(resolve => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
    child.on('error', spawnError => resolve({ spawnError }));
  });
  signals.forEach(signal => process.removeListener(signal, onSignal));
  process.removeListener('exit', cleanUp);
  killGroup(child.pid);

  const failures = failuresFor(outcome, reportFile);
  rmSync(reportDir, { recursive: true, force: true });
  if (failures.length) {
    console.log('Failed for file:', file);
  }
  return { exitCode: failures.length ? 1 : 0, failures };
}

module.exports = { runWtrFile };
