'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const sinon = require('sinon');

const MediaConnectionAlerts = require('../../../../lib/qualityalerts/mediaconnectionalerts');
const QualityAlertManager = require('../../../../lib/qualityalerts/qualityalertmanager');

describe('MediaConnectionAlerts', () => {
  let manager;
  let peerConnectionManager;
  let detector;

  function makePeerConnection(id, iceConnectionState = 'new', connectionState = 'new') {
    return Object.assign(new EventEmitter(), { id, iceConnectionState, connectionState });
  }

  function createPeerConnection(id) {
    const peerConnection = makePeerConnection(id);
    peerConnectionManager._peerConnections.set(id, peerConnection);
    peerConnectionManager.emit('peerConnectionCreated', peerConnection);
    return peerConnection;
  }

  function setIceConnectionState(peerConnection, iceConnectionState) {
    peerConnection.iceConnectionState = iceConnectionState;
    peerConnection.emit('iceConnectionStateChanged');
  }

  function setConnectionState(peerConnection, connectionState) {
    peerConnection.connectionState = connectionState;
    peerConnection.emit('connectionStateChanged');
  }

  function alertTypes() {
    return manager.alerts.map(({ alertType, severity, participantSid, trackSid, trackType }) =>
      `${alertType} ${severity} ${participantSid} ${trackSid} ${trackType}`);
  }

  beforeEach(() => {
    manager = new QualityAlertManager();
    peerConnectionManager = Object.assign(new EventEmitter(), { _peerConnections: new Map() });
    detector = new MediaConnectionAlerts(manager, peerConnectionManager);
  });

  describe('ice-connectivity-lost', () => {
    it('is raised as a Room-level warning when a media connection\'s ICE connection becomes "disconnected"', () => {
      const pc = createPeerConnection('pc1');
      setIceConnectionState(pc, 'connected');
      assert.deepStrictEqual(alertTypes(), []);
      setIceConnectionState(pc, 'disconnected');
      assert.deepStrictEqual(alertTypes(), ['ice-connectivity-lost warning null null null']);
    });

    ['connected', 'completed'].forEach(state => {
      it(`is cleared when the ICE connection becomes "${state}"`, () => {
        const pc = createPeerConnection('pc1');
        setIceConnectionState(pc, 'disconnected');
        setIceConnectionState(pc, state);
        assert.deepStrictEqual(alertTypes(), []);
      });
    });

    it('stays raised when the ICE connection goes from "disconnected" to "checking" or "failed"', () => {
      const pc = createPeerConnection('pc1');
      setIceConnectionState(pc, 'disconnected');
      setIceConnectionState(pc, 'failed');
      setIceConnectionState(pc, 'checking');
      assert.deepStrictEqual(alertTypes(), ['ice-connectivity-lost warning null null null']);
    });

    it('is cleared when the media connection closes, and stops watching it', () => {
      const pc = createPeerConnection('pc1');
      setIceConnectionState(pc, 'disconnected');
      pc.emit('stateChanged', 'closed');
      assert.deepStrictEqual(alertTypes(), []);
      assert.strictEqual(pc.listenerCount('iceConnectionStateChanged'), 0);
      assert.strictEqual(pc.listenerCount('connectionStateChanged'), 0);
      assert.strictEqual(pc.listenerCount('stateChanged'), 0);
    });

    it('stays raised while any media connection is "disconnected"', () => {
      const pc1 = createPeerConnection('pc1');
      const pc2 = createPeerConnection('pc2');
      setIceConnectionState(pc1, 'disconnected');
      setIceConnectionState(pc2, 'disconnected');
      setIceConnectionState(pc1, 'connected');
      assert.deepStrictEqual(alertTypes(), ['ice-connectivity-lost warning null null null']);
      setIceConnectionState(pc2, 'connected');
      assert.deepStrictEqual(alertTypes(), []);
    });
  });

  describe('dtls-handshake-failure', () => {
    it('is raised as a Room-level warning when a media connection fails while its ICE connection is up', () => {
      const pc = createPeerConnection('pc1');
      pc.iceConnectionState = 'connected';
      setConnectionState(pc, 'failed');
      assert.deepStrictEqual(alertTypes(), ['dtls-handshake-failure warning null null null']);
    });

    ['disconnected', 'failed'].forEach(state => {
      it(`is not raised when the media connection fails while its ICE connection is "${state}"`, () => {
        const pc = createPeerConnection('pc1');
        pc.iceConnectionState = state;
        setConnectionState(pc, 'failed');
        assert(!alertTypes().some(alert => alert.startsWith('dtls-handshake-failure')));
      });
    });

    it('stays raised until the media connection closes', () => {
      const pc1 = createPeerConnection('pc1');
      const pc2 = createPeerConnection('pc2');
      pc1.iceConnectionState = 'connected';
      setConnectionState(pc1, 'failed');
      setConnectionState(pc1, 'connected');
      pc2.emit('stateChanged', 'closed');
      assert.deepStrictEqual(alertTypes(), ['dtls-handshake-failure warning null null null']);
      pc1.emit('stateChanged', 'closed');
      assert.deepStrictEqual(alertTypes(), []);
    });
  });

  it('evaluates the media connections that exist when it starts', () => {
    detector.stop();
    peerConnectionManager._peerConnections.set('pc1', makePeerConnection('pc1', 'disconnected'));
    detector = new MediaConnectionAlerts(manager, peerConnectionManager);
    assert.deepStrictEqual(alertTypes(), ['ice-connectivity-lost warning null null null']);
  });

  it('ignores media connection states other than "closed" in "stateChanged"', () => {
    const pc = createPeerConnection('pc1');
    setIceConnectionState(pc, 'disconnected');
    pc.emit('stateChanged', 'open');
    assert.deepStrictEqual(alertTypes(), ['ice-connectivity-lost warning null null null']);
  });

  it('stops watching the PeerConnectionManager and the media connections after #stop', () => {
    const pc = createPeerConnection('pc1');
    detector.stop();
    assert.strictEqual(peerConnectionManager.listenerCount('peerConnectionCreated'), 0);
    assert.strictEqual(pc.listenerCount('iceConnectionStateChanged'), 0);
    setIceConnectionState(pc, 'disconnected');
    assert.deepStrictEqual(alertTypes(), []);
  });

  it('does not throw when it is stopped by an earlier listener for a media connection closing', () => {
    const pc = makePeerConnection('pc1');
    pc.on('stateChanged', () => detector.stop());
    peerConnectionManager.emit('peerConnectionCreated', pc);
    pc.emit('stateChanged', 'closed');
    assert.strictEqual(pc.listenerCount('stateChanged'), 1);
  });

  it('reports one "changed" event when it starts watching a media connection', () => {
    const spy = sinon.spy();
    manager.on('changed', spy);
    const pc = makePeerConnection('pc1', 'disconnected', 'failed');
    peerConnectionManager.emit('peerConnectionCreated', pc);
    sinon.assert.calledOnce(spy);
  });
});
