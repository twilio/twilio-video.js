'use strict';

const childProcess = require('child_process');
const { mkdtempSync, readFileSync, rmSync } = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');

const bundleIntegration = require('./bundleintegration');

const root = join(__dirname, '..');
const config = join('test', 'integration', 'web-test-runner.config.mjs');

// chromedriver and geckodriver, and the browsers they start, share WTR's process
// group, so this reaches the ones a killed or crashed WTR leaves behind. It
// doesn't reach Safari, which safaridriver starts outside the group.
function killGroup(pid) {
  try {
    process.kill(-pid, 'SIGTERM');
  } catch (error) {
    if (error.code !== 'ESRCH') {
      throw error;
    }
  }
}

function readReport(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    console.log(`No Web Test Runner results report: ${error.message}`);
    return null;
  }
}

function exitCodeFor(code, report) {
  if (code === null || !report) {
    return 1;
  }
  if (report.passed + report.failed + report.skipped === 0) {
    return 1;
  }
  return report.failed > 0 || report.sessionErrors > 0 ? 1 : 0;
}

/**
 * Run one spec file under Web Test Runner, the way scripts/karma.js runs one under
 * Karma. Bundles the file, runs WTR on it in its own process group, and kills that
 * group when WTR exits and on SIGINT or SIGTERM (which then exits this process with
 * 130).
 *
 * The result comes from WTR's results report, not its exit code: the file fails
 * when WTR exited by a signal, the report is missing or doesn't parse, it counts
 * no passed, failed or skipped test, or it counts a failed test or a session
 * error. Tests it counts as not run don't fail the file.
 * @param {string} file - path of the spec file
 * @param {object} [deps] - `spawn` and `bundleSpec`, replaceable in tests
 * @returns {Promise<{exitCode: number, failures: string[]}>} `failures` names the
 *   failed tests and session errors, or the bundle error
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
  const child = spawn('npx', ['web-test-runner', '--config', config, bundle], {
    cwd: root,
    // A new process group, so killGroup reaches everything WTR starts. The group
    // doesn't get the terminal's Ctrl-C, hence the signal handlers below.
    detached: true,
    stdio: 'inherit',
    env: Object.assign({}, process.env, { WTR_RESULTS_FILE: reportFile })
  });

  const onSignal = () => {
    killGroup(child.pid);
    rmSync(reportDir, { recursive: true, force: true });
    process.exit(130);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const code = await new Promise(resolve => child.on('exit', resolve));
  process.removeListener('SIGINT', onSignal);
  process.removeListener('SIGTERM', onSignal);
  killGroup(child.pid);

  const report = readReport(reportFile);
  rmSync(reportDir, { recursive: true, force: true });
  const exitCode = exitCodeFor(code, report);
  if (exitCode) {
    console.log('Failed for file:', file);
  }
  return { exitCode, failures: report && Array.isArray(report.failedNames) ? report.failedNames : [] };
}

module.exports = { runWtrFile };
