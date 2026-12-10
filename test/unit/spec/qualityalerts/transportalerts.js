'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const sinon = require('sinon');

const QualityAlertManager = require('../../../../lib/qualityalerts/qualityalertmanager');
const TransportAlerts = require('../../../../lib/qualityalerts/transportalerts');

describe('TransportAlerts', () => {
  let manager;
  let statsPoller;
  let detector;

  beforeEach(() => {
    manager = new QualityAlertManager();
    statsPoller = new EventEmitter();
    detector = new TransportAlerts(manager, statsPoller);
  });

  function pair(local, remote = { candidateType: 'host' }) {
    return {
      activeIceCandidatePair: {
        localCandidate: Object.assign({ candidateType: 'host', protocol: 'udp', relayProtocol: null }, local),
        remoteCandidate: remote
      }
    };
  }

  function emitStats(responses) {
    statsPoller.emit('stats', new Map(Object.entries(responses)));
  }

  function alerts() {
    return manager.alerts.map(({ alertType, severity, participantSid, trackSid, trackType }) =>
      `${alertType} ${severity} ${participantSid} ${trackSid} ${trackType}`);
  }

  [
    ['a host candidate pair', {}],
    ['a server reflexive local candidate', { candidateType: 'srflx' }],
    ['a peer reflexive local candidate', { candidateType: 'prflx' }]
  ].forEach(([description, local]) => {
    it(`raises nothing for ${description} over UDP`, () => {
      emitStats({ pc1: pair(local) });
      assert.deepStrictEqual(alerts(), []);
    });
  });

  it('raises media-connection-tcp-tls for a local candidate over TCP', () => {
    emitStats({ pc1: pair({ protocol: 'tcp' }) });
    assert.deepStrictEqual(alerts(), ['media-connection-tcp-tls warning null null null']);
  });

  it('raises turn-relay-in-use as info for a local relay candidate that reaches the TURN server over UDP', () => {
    emitStats({ pc1: pair({ candidateType: 'relay', relayProtocol: 'udp' }) });
    assert.deepStrictEqual(alerts(), ['turn-relay-in-use info null null null']);
  });

  ['tcp', 'tls'].forEach(relayProtocol => {
    it(`raises media-connection-tcp-tls, and turn-relay-in-use as warning, for a local relay candidate that reaches the TURN server over ${relayProtocol.toUpperCase()}`, () => {
      emitStats({ pc1: pair({ candidateType: 'relay', relayProtocol }) });
      assert.deepStrictEqual(alerts(), [
        'media-connection-tcp-tls warning null null null',
        'turn-relay-in-use warning null null null'
      ]);
    });
  });

  [
    'turn:example.com:3478?transport=tcp',
    'TURN:example.com:3478?Transport=TCP',
    'turns:example.com:443?transport=tcp',
    'turns:example.com:443?transport=udp',
    'TURNS:example.com:443'
  ].forEach(url => {
    it(`raises media-connection-tcp-tls, and turn-relay-in-use as warning, for a local relay candidate without relayProtocol whose URL is ${url}, as on Safari`, () => {
      emitStats({ pc1: pair({ candidateType: 'relay', url }) });
      assert.deepStrictEqual(alerts(), [
        'media-connection-tcp-tls warning null null null',
        'turn-relay-in-use warning null null null'
      ]);
    });
  });

  [
    'turn:example.com:3478?transport=udp',
    'turn:example.com:3478',
    null
  ].forEach(url => {
    it(`raises turn-relay-in-use as info for a local relay candidate without relayProtocol whose URL is ${url}`, () => {
      emitStats({ pc1: pair({ candidateType: 'relay', url }) });
      assert.deepStrictEqual(alerts(), ['turn-relay-in-use info null null null']);
    });
  });

  [
    ['udp', 'turns:example.com:443?transport=tcp', ['turn-relay-in-use info null null null']],
    ['tcp', 'turn:example.com:3478?transport=udp', ['media-connection-tcp-tls warning null null null', 'turn-relay-in-use warning null null null']]
  ].forEach(([relayProtocol, url, expected]) => {
    it(`uses a local relay candidate's relayProtocol ${relayProtocol} over its URL ${url}`, () => {
      emitStats({ pc1: pair({ candidateType: 'relay', relayProtocol, url }) });
      assert.deepStrictEqual(alerts(), expected);
    });
  });

  it('raises turn-relay-in-use as info for a remote relay candidate', () => {
    emitStats({ pc1: pair({}, { candidateType: 'relay' }) });
    assert.deepStrictEqual(alerts(), ['turn-relay-in-use info null null null']);
  });

  it('takes each alert\'s highest severity across media connections', () => {
    emitStats({
      pc1: pair({ candidateType: 'relay', relayProtocol: 'udp' }),
      pc2: pair({ candidateType: 'relay', relayProtocol: 'tls' }),
      pc3: pair({ candidateType: 'relay', relayProtocol: 'udp' })
    });
    assert.deepStrictEqual(alerts(), [
      'media-connection-tcp-tls warning null null null',
      'turn-relay-in-use warning null null null'
    ]);
  });

  it('changes severity and clears when the active candidate pair changes, in one "changed" event per sample', () => {
    const changed = sinon.spy();
    manager.on('changed', changed);
    emitStats({ pc1: pair({ candidateType: 'relay', relayProtocol: 'tcp' }) });
    emitStats({ pc1: pair({ candidateType: 'relay', relayProtocol: 'udp' }) });
    assert.deepStrictEqual(alerts(), ['turn-relay-in-use info null null null']);
    emitStats({ pc1: pair({}) });
    assert.deepStrictEqual(alerts(), []);
    sinon.assert.calledThrice(changed);
  });

  it('ignores media connections without an active candidate pair or local candidate', () => {
    emitStats({ pc1: pair({ protocol: 'tcp' }) });
    emitStats({
      pc1: { activeIceCandidatePair: null },
      pc2: { activeIceCandidatePair: { localCandidate: null, remoteCandidate: { candidateType: 'relay' } } },
      pc3: {}
    });
    assert.deepStrictEqual(alerts(), []);
  });

  it('stops evaluating stats after #stop', () => {
    detector.stop();
    assert.strictEqual(statsPoller.listenerCount('stats'), 0);
  });
});
