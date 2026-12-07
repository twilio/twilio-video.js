'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const sinon = require('sinon');

const ConnectionSlowAlert = require('../../../../lib/qualityalerts/connectionslowalert');
const QualityAlertManager = require('../../../../lib/qualityalerts/qualityalertmanager');

describe('ConnectionSlowAlert', () => {
  let clock;
  let manager;
  let detector;

  function makeRoomSignaling({ mediaRegion = null, participants = 0, iceConnectionState = 'checking' } = {}) {
    return Object.assign(new EventEmitter(), {
      mediaRegion,
      participants: new Map(Array.from({ length: participants }, (_, i) => [`PA${i}`, {}])),
      iceConnectionState
    });
  }

  function setIceConnectionState(roomSignaling, iceConnectionState) {
    roomSignaling.iceConnectionState = iceConnectionState;
    roomSignaling.emit('iceConnectionStateChanged');
  }

  function alerts() {
    return manager.alerts.map(({ alertType, severity, participantSid, trackSid, trackType }) =>
      `${alertType} ${severity} ${participantSid} ${trackSid} ${trackType}`);
  }

  beforeEach(() => {
    clock = sinon.useFakeTimers();
    manager = new QualityAlertManager();
    detector = new ConnectionSlowAlert(manager);
  });

  afterEach(() => {
    detector.stop();
    clock.restore();
  });

  it('raises a Room-level warning 10 s after it starts, then an error at 30 s with the same timestamp', () => {
    detector.start();
    clock.tick(9999);
    assert.deepStrictEqual(alerts(), []);
    clock.tick(1);
    assert.deepStrictEqual(alerts(), ['connection-slow warning null null null']);
    const { timestamp } = manager.alerts[0];
    clock.tick(20000);
    assert.deepStrictEqual(alerts(), ['connection-slow error null null null']);
    assert.strictEqual(manager.alerts[0].timestamp, timestamp);
  });

  [
    ['a Group Room', { mediaRegion: 'us1' }],
    ['a Peer-to-Peer Room with other Participants', { participants: 1 }]
  ].forEach(([description, options]) => {
    describe(`when the signaling connection is established in ${description}`, () => {
      it('waits for a media connection, then clears the alert and stops timing', () => {
        const roomSignaling = makeRoomSignaling(options);
        detector.start();
        clock.tick(10000);
        detector.onSignalingConnected(roomSignaling);
        setIceConnectionState(roomSignaling, 'disconnected');
        assert.deepStrictEqual(alerts(), ['connection-slow warning null null null']);

        setIceConnectionState(roomSignaling, 'connected');
        assert.deepStrictEqual(alerts(), []);
        assert.strictEqual(roomSignaling.listenerCount('iceConnectionStateChanged'), 0);
        clock.tick(20000);
        assert.deepStrictEqual(alerts(), []);
      });

      it('finishes at once if a media connection is already established', () => {
        detector.start();
        detector.onSignalingConnected(makeRoomSignaling(Object.assign({ iceConnectionState: 'completed' }, options)));
        clock.tick(30000);
        assert.deepStrictEqual(alerts(), []);
      });
    });
  });

  it('finishes when the signaling connection is established if no media connection is expected', () => {
    const roomSignaling = makeRoomSignaling();
    detector.start();
    clock.tick(10000);
    detector.onSignalingConnected(roomSignaling);
    assert.deepStrictEqual(alerts(), []);
    assert.strictEqual(roomSignaling.listenerCount('iceConnectionStateChanged'), 0);
    clock.tick(20000);
    assert.deepStrictEqual(alerts(), []);
  });

  it('finishes in a Peer-to-Peer Room when the other Participants leave before a media connection is established', () => {
    const roomSignaling = makeRoomSignaling({ participants: 2 });
    detector.start();
    clock.tick(10000);
    detector.onSignalingConnected(roomSignaling);
    roomSignaling.participants.delete('PA0');
    roomSignaling.emit('participantDisconnected');
    assert.deepStrictEqual(alerts(), ['connection-slow warning null null null']);

    roomSignaling.participants.delete('PA1');
    roomSignaling.emit('participantDisconnected');
    assert.deepStrictEqual(alerts(), []);
    assert.strictEqual(roomSignaling.listenerCount('participantDisconnected'), 0);
    clock.tick(20000);
    assert.deepStrictEqual(alerts(), []);
  });

  it('keeps waiting in a Group Room when the other Participants leave', () => {
    const roomSignaling = makeRoomSignaling({ mediaRegion: 'us1', participants: 1 });
    detector.start();
    detector.onSignalingConnected(roomSignaling);
    roomSignaling.participants.clear();
    roomSignaling.emit('participantDisconnected');
    clock.tick(10000);
    assert.deepStrictEqual(alerts(), ['connection-slow warning null null null']);
  });

  it('stops timing and watching after #stop, without clearing the alert', () => {
    const roomSignaling = makeRoomSignaling({ mediaRegion: 'us1' });
    detector.start();
    clock.tick(10000);
    detector.onSignalingConnected(roomSignaling);
    detector.stop();
    assert.strictEqual(roomSignaling.listenerCount('iceConnectionStateChanged'), 0);
    assert.strictEqual(roomSignaling.listenerCount('participantDisconnected'), 0);
    clock.tick(20000);
    assert.deepStrictEqual(alerts(), ['connection-slow warning null null null']);
  });

  it('can be stopped before it starts', () => {
    detector.stop();
    detector.start();
    clock.tick(10000);
    assert.strictEqual(manager.alerts.length, 1);
  });
});
