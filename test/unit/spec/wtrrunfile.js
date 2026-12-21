'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const { existsSync, writeFileSync } = require('fs');
const { dirname, isAbsolute } = require('path');
const sinon = require('sinon');

const { runWtrFile } = require('../../../scripts/wtrrunfile');

const PID = 4242;
const BUNDLE = '/repo/test/integration/.bundles/connect.mjs';

function makeReport(counts = {}) {
  return Object.assign({ passed: 1, failed: 0, skipped: 0, notRun: 0, sessionErrors: 0, failedNames: [] }, counts);
}

// Its child writes `report` (an object, a raw string, or null for none) to
// WTR_RESULTS_FILE, then exits. With `spawnError`, no pid, 'error' and no 'exit'.
function fakeSpawn({ report = makeReport(), code = 0, signal = null, autoExit = true, spawnError = null } = {}) {
  const fake = { calls: [], child: null };
  fake.exit = () => {
    if (spawnError) {
      fake.child.emit('error', spawnError);
      fake.child.emit('close', -2, null);
      return;
    }
    const { env = {} } = fake.calls[0].options;
    if (report !== null && env.WTR_RESULTS_FILE) {
      writeFileSync(env.WTR_RESULTS_FILE, typeof report === 'string' ? report : JSON.stringify(report));
    }
    fake.child.emit('exit', code, signal);
  };
  fake.spawn = (command, args, options) => {
    fake.calls.push({ command, args, options });
    fake.child = new EventEmitter();
    fake.child.pid = spawnError ? undefined : PID;
    if (autoExit) {
      setImmediate(fake.exit);
    }
    return fake.child;
  };
  return fake;
}

const bundleSpec = () => Promise.resolve(BUNDLE);

function spawned(fake) {
  return new Promise(resolve => {
    const poll = () => (fake.child ? resolve() : setImmediate(poll));
    poll();
  });
}

describe('runWtrFile', () => {
  let sandbox;
  let kill;

  beforeEach(() => {
    sandbox = sinon.sandbox.create();
    kill = sandbox.stub(process, 'kill');
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('runs Web Test Runner on the bundle in a new process group, keeping the environment', async () => {
    const fake = fakeSpawn();
    await runWtrFile('test/integration/spec/connect.js', { spawn: fake.spawn, bundleSpec });
    const { args, options } = fake.calls[0];
    assert.strictEqual(args[args.length - 1], BUNDLE);
    assert.strictEqual(options.detached, true);
    assert.strictEqual(options.env.PATH, process.env.PATH);
  });

  it('runs the Web Test Runner installed in the repo, not one npx would download', async () => {
    const fake = fakeSpawn();
    await runWtrFile('a.js', { spawn: fake.spawn, bundleSpec });
    const { command } = fake.calls[0];
    assert(isAbsolute(command) && existsSync(command), `${command} is not an installed file`);
  });

  it('fails, with how many, when tests did not run', async () => {
    const fake = fakeSpawn({ report: makeReport({ passed: 1, notRun: 2 }), code: 1 });
    const result = await runWtrFile('a.js', { spawn: fake.spawn, bundleSpec });
    assert.deepStrictEqual(result, { exitCode: 1, failures: ['tests not run: 2'] });
  });

  it('fails with the failed test names when the report counts a failed test', async () => {
    const fake = fakeSpawn({ report: makeReport({ failed: 1, failedNames: ['connect > fails'] }) });
    const result = await runWtrFile('a.js', { spawn: fake.spawn, bundleSpec });
    assert.deepStrictEqual(result, { exitCode: 1, failures: ['connect > fails'] });
  });

  it('fails when the report counts a session error', async () => {
    const fake = fakeSpawn({
      report: makeReport({ sessionErrors: 1, failedNames: ['session error: before hook threw'] })
    });
    const result = await runWtrFile('a.js', { spawn: fake.spawn, bundleSpec });
    assert.deepStrictEqual(result, { exitCode: 1, failures: ['session error: before hook threw'] });
  });

  it('fails when the report counts no passed, failed or skipped test', async () => {
    const fake = fakeSpawn({ report: makeReport({ passed: 0 }) });
    const result = await runWtrFile('a.js', { spawn: fake.spawn, bundleSpec });
    assert.deepStrictEqual(result, { exitCode: 1, failures: ['no test ran'] });
  });

  it('fails when WTR wrote no report', async () => {
    const fake = fakeSpawn({ report: null });
    const result = await runWtrFile('a.js', { spawn: fake.spawn, bundleSpec });
    assert.strictEqual(result.exitCode, 1);
    assert.match(result.failures.join('\n'), /^no results report: .*ENOENT/);
  });

  it('fails when the report does not parse', async () => {
    const fake = fakeSpawn({ report: '{"passed": 1,' });
    const result = await runWtrFile('a.js', { spawn: fake.spawn, bundleSpec });
    assert.strictEqual(result.exitCode, 1);
    assert.match(result.failures.join('\n'), /^no results report: .*JSON/);
  });

  it('fails when WTR exits by a signal, even with a passing report', async () => {
    const fake = fakeSpawn({ code: null, signal: 'SIGKILL' });
    const result = await runWtrFile('a.js', { spawn: fake.spawn, bundleSpec });
    assert.deepStrictEqual(result, { exitCode: 1, failures: ['Web Test Runner exited by SIGKILL'] });
  });

  it('fails the file, without killing a process group, when WTR cannot start', async () => {
    const error = Object.assign(new Error('spawn web-test-runner ENOENT'), { code: 'ENOENT' });
    const fake = fakeSpawn({ spawnError: error });
    const result = await runWtrFile('a.js', { spawn: fake.spawn, bundleSpec });
    assert.deepStrictEqual(result, { exitCode: 1, failures: ['spawn error: spawn web-test-runner ENOENT'] });
    sinon.assert.notCalled(kill);
  });

  it('fails the file without running WTR when the bundle does not build', async () => {
    const fake = fakeSpawn();
    const result = await runWtrFile('a.js', {
      spawn: fake.spawn,
      bundleSpec: () => Promise.reject(new Error('Could not resolve "./nope"'))
    });
    assert.deepStrictEqual(result, { exitCode: 1, failures: ['bundle error: Could not resolve "./nope"'] });
    assert.strictEqual(fake.calls.length, 0);
  });

  [
    ['a passing run', {}],
    ['a run with a failed test', { report: makeReport({ failed: 1, failedNames: ['x'] }), code: 1 }],
    ['a run with no report', { report: null, code: 1 }],
    ['a run killed by a signal', { code: null, signal: 'SIGKILL', report: null }]
  ].forEach(([name, options]) => {
    it(`kills the process group after ${name}`, async () => {
      const fake = fakeSpawn(options);
      await runWtrFile('a.js', { spawn: fake.spawn, bundleSpec });
      sinon.assert.calledWith(kill, -PID, 'SIGTERM');
    });
  });

  [
    ['ESRCH', 'is already gone'],
    ['EPERM', 'holds only exited processes not yet reaped (macOS)']
  ].forEach(([code, name]) => {
    it(`still resolves when the process group ${name}`, async () => {
      kill.throws(Object.assign(new Error(`kill ${code}`), { code }));
      const fake = fakeSpawn();
      const result = await runWtrFile('a.js', { spawn: fake.spawn, bundleSpec });
      assert.deepStrictEqual(result, { exitCode: 0, failures: [] });
    });
  });

  ['SIGINT', 'SIGTERM', 'SIGHUP'].forEach(signal => {
    it(`kills the process group and exits 130 on ${signal} while WTR runs`, async () => {
      const exit = sandbox.stub(process, 'exit');
      const before = process.listeners(signal);
      // process.exit is stubbed, so WTR still exits afterwards, with no report.
      const fake = fakeSpawn({ autoExit: false, report: null });
      const run = runWtrFile('a.js', { spawn: fake.spawn, bundleSpec });
      await spawned(fake);
      const added = process.listeners(signal).filter(listener => !before.includes(listener));
      assert.strictEqual(added.length, 1);
      // Call the handler directly: emitting the signal would also reach mocha's handlers.
      added[0]();
      sinon.assert.calledWith(kill, -PID, 'SIGTERM');
      sinon.assert.calledWith(exit, 130);
      assert.strictEqual(existsSync(dirname(fake.calls[0].options.env.WTR_RESULTS_FILE)), false, 'report dir left behind');
      fake.exit();
      await run;
    });
  });

  it('kills the process group if this process exits while WTR runs', async () => {
    const before = process.listeners('exit');
    const fake = fakeSpawn({ autoExit: false, report: null });
    const run = runWtrFile('a.js', { spawn: fake.spawn, bundleSpec });
    await spawned(fake);
    const added = process.listeners('exit').filter(listener => !before.includes(listener));
    assert.strictEqual(added.length, 1);
    // Emitting 'exit' would also run mocha's and nyc's handlers.
    added[0]();
    sinon.assert.calledWith(kill, -PID, 'SIGTERM');
    assert.strictEqual(existsSync(dirname(fake.calls[0].options.env.WTR_RESULTS_FILE)), false, 'report dir left behind');
    fake.exit();
    await run;
  });

  it('removes its signal and exit handlers once WTR exits', async () => {
    const events = ['SIGINT', 'SIGTERM', 'SIGHUP', 'exit'];
    const count = () => events.map(event => process.listenerCount(event));
    const before = count();
    const fake = fakeSpawn();
    await runWtrFile('a.js', { spawn: fake.spawn, bundleSpec });
    assert.deepStrictEqual(count(), before);
  });
});
