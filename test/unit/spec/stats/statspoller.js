'use strict';

const assert = require('assert');
const sinon = require('sinon');

const StatsPoller = require('../../../../lib/stats/statspoller');

describe('StatsPoller', () => {
  let clock;
  let poller;
  let statsSource;
  let onStats;

  beforeEach(() => {
    clock = sinon.useFakeTimers();
    statsSource = { getStats: sinon.stub().resolves('stats') };
    poller = new StatsPoller(statsSource, 1000);
    onStats = sinon.spy();
    poller.on('stats', onStats);
  });

  afterEach(() => {
    poller.stop();
    clock.restore();
  });

  function flushPromises(count = 5) {
    return count > 0 ? Promise.resolve().then(() => flushPromises(count - 1)) : Promise.resolve();
  }

  async function tickAsync(ms) {
    if (ms <= 0) {
      return;
    }
    clock.tick(1000);
    await flushPromises();
    await tickAsync(ms - 1000);
  }

  it('does not poll before #start', async () => {
    await tickAsync(3000);
    sinon.assert.notCalled(statsSource.getStats);
  });

  it('emits the result of getStats() every interval', async () => {
    poller.start();
    await tickAsync(2000);
    sinon.assert.calledTwice(statsSource.getStats);
    assert.deepStrictEqual(onStats.args, [['stats'], ['stats']]);
  });

  it('does not start a second interval when #start is called again', async () => {
    poller.start();
    poller.start();
    await tickAsync(1000);
    sinon.assert.calledOnce(statsSource.getStats);
  });

  it('skips a tick while a getStats() call is pending', async () => {
    let resolve;
    statsSource.getStats.onFirstCall().returns(new Promise(r => { resolve = r; }));
    poller.start();
    await tickAsync(2000);
    sinon.assert.calledOnce(statsSource.getStats);
    resolve('first');
    await flushPromises();
    await tickAsync(1000);
    sinon.assert.calledTwice(statsSource.getStats);
    assert.deepStrictEqual(onStats.args, [['first'], ['stats']]);
  });

  it('does not emit when getStats() rejects, and keeps polling', async () => {
    statsSource.getStats.onFirstCall().rejects(new Error('foo'));
    poller.start();
    await tickAsync(2000);
    assert.deepStrictEqual(onStats.args, [['stats']]);
  });

  it('stops polling on #stop, and does not emit for a call in progress', async () => {
    let resolve;
    statsSource.getStats.onFirstCall().returns(new Promise(r => { resolve = r; }));
    poller.start();
    await tickAsync(1000);
    poller.stop();
    resolve('late');
    await tickAsync(3000);
    sinon.assert.calledOnce(statsSource.getStats);
    sinon.assert.notCalled(onStats);
  });
});
