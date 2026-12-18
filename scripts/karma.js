#!/usr/bin/env node
'use strict';

const { appendFileSync, readdirSync, statSync } = require('fs');
const { Server, config: { parseConfig }, stopper } = require('karma');
const { resolve: resolvePath } = require('path');
const { join } = require('path');

const staticServer = require('node-http-server');

const { formatSummary, parseRetries, runWithRetries } = require('./retry');
const { shardFiles } = require('./shard');
const { runWtrFile } = require('./wtrrunfile');
const timings = require('../test/integration/timings.json');

const configFile = join(__dirname, '..', process.argv[2]);
const integrationTests = join(__dirname, '..', 'test', 'integration', 'spec');
const dockerIntegrationTests = join(__dirname, '..', 'test', 'integration', 'spec', 'docker');
const isDocker = require('is-docker')();
const DockerProxyServer = require('../docker/dockerProxyServer');

const testRunner = process.env.TEST_RUNNER || 'karma';
if (testRunner !== 'karma' && testRunner !== 'wtr') {
  throw new Error(`TEST_RUNNER must be karma or wtr, got ${JSON.stringify(testRunner)}`);
}

function getTestPaths(path) {
  const stat = statSync(path);
  if (stat && stat.isDirectory()) {
    return readdirSync(path).reduce((files, file) => {
      return files.concat(getTestPaths(`${path}/${file}`));
    }, []);
  }
  return [path];
}

function filterTests(paths) {
  if (process.env.TEST_FILES) {
    let testFiles = process.env.TEST_FILES.split('\n');
    testFiles = testFiles.map(file => resolvePath(file));
    return paths.filter(path => testFiles.includes(path));
  }
  return paths;
}

// NOTE(mroberts): We have a memory leak, either in twilio-video.js or in
// Firefox, that causes Firefox to slow down after running a bunch of tests that
// exercise WebRTC APIs. To workaround this, we spawn Karma for each integration
// test module.
async function main() {
  let dockerProxy = null;
  if (isDocker) {
    console.log('running tests inside docker!');
    try {
      dockerProxy = new DockerProxyServer();
      await dockerProxy.startServer();
      console.log('DockerProxyServer started successfully. Network tests may run as part of this run!');
    } catch (err) {
      // NOTE(mpatwardhan): This can happen in CI environment, when we run integration tests inside docker
      // container without mapping docker socket inside the container.
      console.log('DockerProxyServer failed to start.  Network tests will not run as part of this run!');
      dockerProxy = null;
    }
  }

  const retries = parseRetries(process.env.TEST_RETRIES);
  const files = shardFiles(
    filterTests(getTestPaths(dockerProxy ? dockerIntegrationTests : integrationTests)),
    process.env.TEST_SHARD,
    timings);
  if (process.env.TEST_SHARD) {
    console.log(`TEST_SHARD ${process.env.TEST_SHARD} runs:\n${files.join('\n')}`);
  }

  // NOTE(mmalavalli): Deploy the file server. This is used to serve static assets
  // like images, music files, etc. which are used by some integration tests.
  // Web Test Runner serves them itself (test/integration/web-test-runner.config.mjs).
  if (testRunner === 'karma') {
    await new Promise(resolve => staticServer.deploy({
      contentType: { m4a: 'audio/mp4' },
      port: 9877,
      root: `${process.cwd()}/test/`
    }, resolve));
  }

  const runKarmaFile = file => new Promise(resolve => {
    const config = parseConfig(configFile, { files: [file] });
    const failures = [];
    const server = new Server(config, exitCode => {
      if (exitCode) {
        console.log('Failed for file:', file);
      }
      resolve({ exitCode, failures });
    });
    // Failed hooks are reported as results too, named after the hook.
    server.on('spec_complete', (browser, result) => {
      if (!result.success && !result.skipped) {
        failures.push(result.suite.concat(result.description).join(' > '));
      }
    });
    server.start();
    process.once('exit', () => stopper.stop(config));
    process.once('SIGINT', () => process.exit());
  });
  const runFile = testRunner === 'wtr' ? runWtrFile : runKarmaFile;

  // NOTE(mpatwardhan) if tests fail for one file,
  // note the exitcode but continue running for rest
  // of the files.
  const result = await runWithRetries(files, runFile, retries);

  const summary = formatSummary(result);
  if (summary) {
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
    }
  }

  if (dockerProxy) {
    dockerProxy.stopServer();
  }
  process.exit(result.exitCode);
}

main();
