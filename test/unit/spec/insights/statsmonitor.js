'use strict';

const assert = require('assert');
const sinon = require('sinon');
const { EventEmitter } = require('events');
const StatsMonitor = require('../../../../lib/insights/statsmonitor');
const telemetry = require('../../../../lib/insights/telemetry');

describe('StatsMonitor', () => {
  let log;
  let statsMonitor;
  let clock;
  let statsPoller;
  let telemetryInfoSpy;
  let telemetryWarningSpy;

  beforeEach(() => {
    clock = sinon.useFakeTimers();

    log = {
      debug: sinon.spy(),
      warn: sinon.spy()
    };

    statsPoller = new EventEmitter();
    telemetryInfoSpy = sinon.spy(telemetry, 'info');
    telemetryWarningSpy = sinon.spy(telemetry, 'warning');
  });

  afterEach(() => {
    if (statsMonitor) {
      statsMonitor.cleanup();
      statsMonitor = null;
    }
    clock.restore();
    telemetryInfoSpy.restore();
    telemetryWarningSpy.restore();
  });

  describe('stats collection', () => {
    it('should analyze stats each time the stats poller emits them', () => {
      statsMonitor = new StatsMonitor(statsPoller, log, {
        collectionIntervalMs: 1000
      });
      const analyzeStats = sinon.spy(statsMonitor, '_analyzeStats');
      const stats = new Map();

      statsPoller.emit('stats', stats);

      assert.strictEqual(statsMonitor._statsCollectionCount, 1);
      sinon.assert.calledWith(analyzeStats, stats, false, false);
    });

    it('should publish a stats report every publishIntervalMs / collectionIntervalMs collections', () => {
      statsMonitor = new StatsMonitor(statsPoller, log, {
        publishIntervalMs: 3000,
        collectionIntervalMs: 1000
      });
      const analyzeStats = sinon.spy(statsMonitor, '_analyzeStats');

      [1, 2, 3].forEach(() => statsPoller.emit('stats', new Map()));

      assert.deepStrictEqual(analyzeStats.args.map(args => args[1]), [false, false, true]);
    });

    it('should handle stats analysis errors gracefully', () => {
      statsMonitor = new StatsMonitor(statsPoller, log);
      sinon.stub(statsMonitor, '_analyzeStats').throws(new Error('Stats error'));

      assert.doesNotThrow(() => statsPoller.emit('stats', new Map()));
    });
  });

  describe('network type change detection', () => {
    beforeEach(() => {
      statsMonitor = new StatsMonitor(statsPoller, log);
      telemetryInfoSpy.resetHistory();
    });

    it('should publish event on first active pair', () => {
      const response = {
        activeIceCandidatePair: {
          localCandidate: { networkType: 'wifi' }
        }
      };

      statsMonitor._checkNetworkTypeChanges(response);

      sinon.assert.calledWith(telemetryInfoSpy, {
        group: 'network',
        name: 'network-type-changed',
        payload: { networkType: 'wifi' }
      });
    });

    it('should publish event when network type changes', () => {
      statsMonitor._checkNetworkTypeChanges({
        activeIceCandidatePair: { localCandidate: { networkType: 'wifi' } }
      });
      telemetryInfoSpy.resetHistory();

      statsMonitor._checkNetworkTypeChanges({
        activeIceCandidatePair: { localCandidate: { networkType: 'cellular' } }
      });

      sinon.assert.calledWith(telemetryInfoSpy, sinon.match({
        payload: { networkType: 'cellular' }
      }));
    });

    it('should not publish event when network type stays the same', () => {
      const response = {
        activeIceCandidatePair: { localCandidate: { networkType: 'wifi' } }
      };

      statsMonitor._checkNetworkTypeChanges(response);
      telemetryInfoSpy.resetHistory();
      statsMonitor._checkNetworkTypeChanges(response);

      sinon.assert.notCalled(telemetryInfoSpy);
    });

    it('should handle missing network type gracefully', () => {
      const response = {
        activeIceCandidatePair: { localCandidate: {} }
      };

      statsMonitor._checkNetworkTypeChanges(response);

      sinon.assert.notCalled(telemetryInfoSpy);
    });
  });

  describe('quality limitation tracking', () => {
    beforeEach(() => {
      statsMonitor = new StatsMonitor(statsPoller, log);
      telemetryInfoSpy.resetHistory();
    });

    it('should publish event when quality limitation reason changes', () => {
      const trackStats = [{ trackSid: 'MT123', qualityLimitationReason: 'bandwidth' }];

      statsMonitor._checkQualityLimitations(trackStats);

      sinon.assert.calledWith(telemetryInfoSpy, {
        group: 'quality',
        name: 'quality-limitation-state-changed',
        payload: {
          trackSid: 'MT123',
          qualityLimitationReason: 'bandwidth'
        }
      });
    });

    it('should not publish event when reason stays the same', () => {
      const trackStats = [{ trackSid: 'MT123', qualityLimitationReason: 'bandwidth' }];

      statsMonitor._checkQualityLimitations(trackStats);
      telemetryInfoSpy.resetHistory();
      statsMonitor._checkQualityLimitations(trackStats);

      sinon.assert.notCalled(telemetryInfoSpy);
    });
  });

  describe('track stall detection', () => {
    beforeEach(() => {
      statsMonitor = new StatsMonitor(statsPoller, log);
      telemetryInfoSpy.resetHistory();
      telemetryWarningSpy.resetHistory();
    });

    it('should publish track-stalled event when frame rate drops below threshold', () => {
      statsMonitor._checkTrackStalls([{ trackSid: 'MT123', frameRateReceived: 0.3 }]);

      sinon.assert.calledWith(telemetryWarningSpy, {
        group: 'track-warning-raised',
        name: 'track-stalled',
        payload: {
          trackSid: 'MT123',
          frameRate: 0.3,
          threshold: 0.5,
          trackType: 'video'
        }
      });
    });

    it('should publish cleared event when frame rate recovers', () => {
      statsMonitor._checkTrackStalls([{ trackSid: 'MT123', frameRateReceived: 0.3 }]);
      telemetryInfoSpy.resetHistory();
      telemetryWarningSpy.resetHistory();

      statsMonitor._checkTrackStalls([{ trackSid: 'MT123', frameRateReceived: 10 }]);

      sinon.assert.calledWith(telemetryInfoSpy, {
        group: 'track-warning-cleared',
        name: 'track-stalled',
        payload: {
          trackSid: 'MT123',
          frameRate: 10,
          threshold: 5,
          trackType: 'video'
        }
      });
    });
  });

  describe('cleanup', () => {
    it('should stop stats collection and clear state', () => {
      statsMonitor = new StatsMonitor(statsPoller, log);
      statsMonitor._stalledTrackSids.add('MT456');

      statsMonitor.cleanup();

      assert.strictEqual(statsPoller.listenerCount('stats'), 0);
      assert.strictEqual(statsMonitor._stalledTrackSids.size, 0);
    });
  });
});
