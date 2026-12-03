'use strict';

const assert = require('assert');
const sinon = require('sinon');

const QualityAlertManager = require('../../../../lib/qualityalerts/qualityalertmanager');

describe('QualityAlertManager', () => {
  const trackAlert = { alertType: 'high-rtt', severity: 'warning', participantSid: 'PA000', trackSid: 'MT000', trackType: 'audio' };
  const roomAlert = { alertType: 'turn-relay-in-use', severity: 'info' };
  let clock;
  let manager;
  let changed;

  beforeEach(() => {
    clock = sinon.useFakeTimers(1000);
    manager = new QualityAlertManager();
    changed = sinon.spy();
    manager.on('changed', changed);
  });

  afterEach(() => {
    clock.restore();
  });

  describe('#raise', () => {
    it('reports a new alert with its fields, an ISO 8601 timestamp and null defaults', () => {
      manager.raise(trackAlert);
      manager.raise(roomAlert);
      assert.deepStrictEqual(manager.alerts, [
        Object.assign({}, trackAlert, { timestamp: new Date(1000).toISOString() }),
        { alertType: 'turn-relay-in-use', severity: 'info', timestamp: new Date(1000).toISOString(), participantSid: null, trackSid: null, trackType: null }
      ]);
      sinon.assert.calledTwice(changed);
    });

    it('emits the current alerts and the alerts before the change', () => {
      manager.raise(trackAlert);
      const previous = manager.alerts;
      manager.raise(roomAlert);
      assert.strictEqual(changed.args[1][0], manager.alerts);
      assert.strictEqual(changed.args[1][1], previous);
    });

    it('freezes the array and each alert', () => {
      manager.raise(trackAlert);
      assert(Object.isFrozen(manager.alerts));
      assert(Object.isFrozen(manager.alerts[0]));
    });

    it('does nothing when the same alert is active with the same severity', () => {
      manager.raise(trackAlert);
      manager.raise(Object.assign({}, trackAlert, { trackType: 'video' }));
      sinon.assert.calledOnce(changed);
    });

    it('changes the severity of an active alert and keeps its timestamp', () => {
      manager.raise(trackAlert);
      const { timestamp } = manager.alerts[0];
      clock.tick(5000);
      manager.raise(Object.assign({}, trackAlert, { severity: 'error' }));
      sinon.assert.calledTwice(changed);
      assert.strictEqual(manager.alerts.length, 1);
      assert.strictEqual(manager.alerts[0].severity, 'error');
      assert.strictEqual(manager.alerts[0].timestamp, timestamp);
      assert.strictEqual(changed.args[1][1][0].severity, 'warning');
    });

    it('treats alerts with a different participantSid or trackSid as different alerts', () => {
      manager.raise(trackAlert);
      manager.raise(Object.assign({}, trackAlert, { trackSid: 'MT111' }));
      manager.raise(Object.assign({}, trackAlert, { participantSid: 'PA111' }));
      assert.strictEqual(manager.alerts.length, 3);
    });
  });

  describe('#clear', () => {
    it('clears an active alert', () => {
      manager.raise(trackAlert);
      manager.clear('high-rtt', 'PA000', 'MT000');
      assert.deepStrictEqual(manager.alerts, []);
      sinon.assert.calledTwice(changed);
    });

    it('does nothing when the alert is not active', () => {
      manager.raise(trackAlert);
      manager.clear('high-rtt', 'PA000', 'MT111');
      manager.clear('turn-relay-in-use');
      sinon.assert.calledOnce(changed);
    });
  });

  describe('#clearParticipant and #clearTrack', () => {
    beforeEach(() => {
      manager.raise(trackAlert);
      manager.raise(Object.assign({}, trackAlert, { alertType: 'high-jitter' }));
      manager.raise(Object.assign({}, trackAlert, { trackSid: 'MT111' }));
      manager.raise(roomAlert);
      changed.resetHistory();
    });

    it('#clearTrack clears every alert about the Track in one event', () => {
      manager.clearTrack('MT000');
      sinon.assert.calledOnce(changed);
      assert.deepStrictEqual(manager.alerts.map(alert => alert.trackSid), ['MT111', null]);
    });

    it('#clearParticipant clears every alert about the Participant in one event', () => {
      manager.clearParticipant('PA000');
      sinon.assert.calledOnce(changed);
      assert.deepStrictEqual(manager.alerts.map(alert => alert.alertType), ['turn-relay-in-use']);
    });

    it('does nothing when no alert matches', () => {
      manager.clearTrack('MT999');
      manager.clearParticipant('PA999');
      sinon.assert.notCalled(changed);
    });
  });

  describe('#batch', () => {
    it('reports the changes made inside it in one event', () => {
      manager.batch(() => {
        manager.raise(trackAlert);
        manager.raise(roomAlert);
      });
      sinon.assert.calledOnce(changed);
      assert.strictEqual(manager.alerts.length, 2);
    });

    it('does not emit when the changes cancel out', () => {
      manager.batch(() => {
        manager.raise(trackAlert);
        manager.clear('high-rtt', 'PA000', 'MT000');
      });
      sinon.assert.notCalled(changed);
    });

    it('reports the changes when the function throws', () => {
      assert.throws(() => manager.batch(() => {
        manager.raise(trackAlert);
        throw new Error('foo');
      }));
      sinon.assert.calledOnce(changed);
    });
  });

  describe('#hold and #release', () => {
    it('keeps the reported alerts until release, then reports the net change in one event', () => {
      manager.raise(trackAlert);
      manager.hold();
      manager.clear('high-rtt', 'PA000', 'MT000');
      manager.raise(roomAlert);
      assert.strictEqual(manager.alerts[0].alertType, 'high-rtt');
      sinon.assert.calledOnce(changed);

      manager.release();
      sinon.assert.calledTwice(changed);
      assert.deepStrictEqual(manager.alerts.map(alert => alert.alertType), ['turn-relay-in-use']);
    });

    it('keeps the timestamp of an alert cleared and raised again while held', () => {
      manager.raise(trackAlert);
      const { timestamp } = manager.alerts[0];
      manager.hold();
      manager.clear('high-rtt', 'PA000', 'MT000');
      clock.tick(5000);
      manager.raise(trackAlert);
      manager.release();
      sinon.assert.calledOnce(changed);
      assert.strictEqual(manager.alerts[0].timestamp, timestamp);
    });

    it('reports a severity change made while held', () => {
      manager.raise(trackAlert);
      manager.hold();
      manager.raise(Object.assign({}, trackAlert, { severity: 'error' }));
      manager.release();
      sinon.assert.calledTwice(changed);
      assert.strictEqual(manager.alerts[0].severity, 'error');
    });

    it('does not emit on release when nothing changed', () => {
      manager.hold();
      manager.release();
      sinon.assert.notCalled(changed);
    });
  });

  describe('#stop', () => {
    it('keeps the reported alerts and ignores later changes', () => {
      manager.raise(trackAlert);
      const alerts = manager.alerts;
      manager.stop();
      manager.clear('high-rtt', 'PA000', 'MT000');
      manager.clearTrack('MT000');
      manager.raise(roomAlert);
      manager.release();
      sinon.assert.calledOnce(changed);
      assert.strictEqual(manager.alerts, alerts);
    });
  });
});
