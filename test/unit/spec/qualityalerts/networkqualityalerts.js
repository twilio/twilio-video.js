'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const sinon = require('sinon');

const NetworkQualityAlerts = require('../../../../lib/qualityalerts/networkqualityalerts');
const QualityAlertManager = require('../../../../lib/qualityalerts/qualityalertmanager');

describe('NetworkQualityAlerts', () => {
  let manager;
  let statsPoller;
  let localTrack;
  let remoteTrack;
  let localParticipant;
  let participants;
  let detector;

  beforeEach(() => {
    manager = new QualityAlertManager();
    statsPoller = new EventEmitter();
    localTrack = { isEnabled: true, isStopped: false };
    remoteTrack = { isEnabled: true, isSwitchedOff: false };
    localParticipant = { sid: 'PA1', tracks: new Map([['MT1', { track: localTrack }]]) };
    participants = new Map([['PA2', { sid: 'PA2', tracks: new Map([['MT2', { track: remoteTrack }]]) }]]);
    detector = new NetworkQualityAlerts(manager, statsPoller, localParticipant, participants);
  });

  function emitStats(responses) {
    statsPoller.emit('stats', new Map(Object.entries(responses)));
  }

  function emitSamples(count, makeResponses) {
    for (let i = 1; i <= count; i++) {
      emitStats(makeResponses(i));
    }
  }

  function alertTypes() {
    return manager.alerts.map(({ alertType, participantSid, trackSid, trackType }) =>
      `${alertType} ${participantSid} ${trackSid} ${trackType}`);
  }

  describe('high-packet-loss', () => {
    function local(fractionLost) {
      return () => ({ pc1: { localAudioTrackStats: [{ trackSid: 'MT1', ssrc: '1', fractionLost }] } });
    }

    it('is raised for a LocalTrack after 3 samples of fractionLost over 5 % and cleared after 5 samples under', () => {
      emitSamples(2, local(0.1));
      assert.deepStrictEqual(alertTypes(), []);
      emitStats(local(0.1)());
      assert.deepStrictEqual(alertTypes(), ['high-packet-loss PA1 MT1 audio']);

      emitSamples(4, local(0));
      assert.deepStrictEqual(alertTypes(), ['high-packet-loss PA1 MT1 audio']);
      emitStats(local(0)());
      assert.deepStrictEqual(alertTypes(), []);
    });

    it('is not raised for a LocalTrack from packetsLost and packetsSent', () => {
      emitSamples(3, i => ({ pc1: { localAudioTrackStats: [
        { trackSid: 'MT1', ssrc: '1', packetsSent: i * 100, packetsLost: i * 10 }
      ] } }));
      assert.deepStrictEqual(alertTypes(), []);
    });

    function remote(lostPerSample, receivedPerSample = 100) {
      return i => ({ pc1: { remoteVideoTrackStats: [
        { trackSid: 'MT2', ssrc: '2', packetsReceived: i * receivedPerSample, packetsLost: i * lostPerSample }
      ] } });
    }

    it('is raised for a RemoteTrack using packetsReceived, with the RemoteParticipant\'s sid, after a baseline sample', () => {
      emitSamples(3, remote(10));
      assert.deepStrictEqual(alertTypes(), []);
      emitStats(remote(10)(4));
      assert.deepStrictEqual(alertTypes(), ['high-packet-loss PA2 MT2 video']);
    });

    it('does not count a RemoteTrack\'s loss from before its baseline sample', () => {
      // NOTE: Half of the first 2000 packets were lost before the baseline sample.
      const afterBaseline = i => ({ pc1: { remoteVideoTrackStats: [
        { trackSid: 'MT2', ssrc: '2', packetsReceived: 1000 + i * 100, packetsLost: 1000 + i * 10 }
      ] } });
      emitSamples(3, i => afterBaseline(i - 1));
      assert.deepStrictEqual(alertTypes(), []);
      emitStats(afterBaseline(3));
      assert.deepStrictEqual(alertTypes(), ['high-packet-loss PA2 MT2 video']);
    });

    it('keeps a RemoteTrack\'s alert while no packets are expected', () => {
      emitSamples(4, remote(10));
      const stalled = remote(10)(4);
      emitSamples(5, () => stalled);
      assert.deepStrictEqual(alertTypes(), ['high-packet-loss PA2 MT2 video']);
    });

    it('is not raised for a LocalTrack at 5 %', () => {
      emitSamples(5, local(0.05));
      assert.deepStrictEqual(alertTypes(), []);
    });

    it('is not raised for a RemoteTrack at 5 % of the expected packets', () => {
      emitSamples(5, remote(5, 95));
      assert.deepStrictEqual(alertTypes(), []);
    });
  });

  describe('high-rtt', () => {
    it('is raised for a LocalTrack after 3 samples over 300 ms', () => {
      emitSamples(3, () => ({ pc1: { localVideoTrackStats: [{ trackSid: 'MT1', ssrc: '1', roundTripTime: 301 }] } }));
      assert.deepStrictEqual(alertTypes(), ['high-rtt PA1 MT1 video']);
    });

    it('is not raised for a RemoteTrack', () => {
      emitSamples(3, () => ({ pc1: { remoteAudioTrackStats: [{ trackSid: 'MT2', ssrc: '2', roundTripTime: 1000 }] } }));
      assert.deepStrictEqual(alertTypes(), []);
    });
  });

  describe('high-jitter', () => {
    it('is raised for a RemoteTrack after 3 samples over 30 ms', () => {
      emitSamples(3, () => ({ pc1: { remoteAudioTrackStats: [{ trackSid: 'MT2', ssrc: '2', jitter: 31 }] } }));
      assert.deepStrictEqual(alertTypes(), ['high-jitter PA2 MT2 audio']);
    });
  });

  it('uses each Track\'s worst value across simulcast layers and media connections', () => {
    emitSamples(3, () => ({
      pc1: { localVideoTrackStats: [
        { trackSid: 'MT1', ssrc: '1', packetsSent: 100 },
        { trackSid: 'MT1', ssrc: '2', roundTripTime: 400 }
      ] },
      pc2: { localVideoTrackStats: [{ trackSid: 'MT1', ssrc: '3', roundTripTime: 100 }] }
    }));
    assert.deepStrictEqual(alertTypes(), ['high-rtt PA1 MT1 video']);
  });

  it('skips a simulcast layer that sent no packets since the previous sample', () => {
    emitSamples(5, i => ({
      pc1: { localVideoTrackStats: [
        { trackSid: 'MT1', ssrc: '1', packetsSent: i * 100, roundTripTime: 100, jitter: 10, fractionLost: 0 },
        { trackSid: 'MT1', ssrc: '2', packetsSent: 100, roundTripTime: 400, jitter: 50, fractionLost: 0.2 }
      ] }
    }));
    assert.deepStrictEqual(alertTypes(), []);
  });

  it('clears a LocalTrack\'s alerts after 5 samples in which none of its simulcast layers sent packets', () => {
    emitSamples(4, i => ({ pc1: { localVideoTrackStats: [{ trackSid: 'MT1', ssrc: '1', packetsSent: i * 100, roundTripTime: 400 }] } }));
    assert.deepStrictEqual(alertTypes(), ['high-rtt PA1 MT1 video']);
    const paused = () => ({ pc1: { localVideoTrackStats: [{ trackSid: 'MT1', ssrc: '1', packetsSent: 400, roundTripTime: 400 }] } });
    emitSamples(4, paused);
    assert.deepStrictEqual(alertTypes(), ['high-rtt PA1 MT1 video']);
    emitStats(paused());
    assert.deepStrictEqual(alertTypes(), []);
  });

  it('keeps a Track\'s alerts when a sample has no value for the metric', () => {
    const jittery = () => ({ pc1: { remoteAudioTrackStats: [{ trackSid: 'MT2', ssrc: '2', jitter: 50 }] } });
    emitSamples(3, jittery);
    emitSamples(5, () => ({ pc1: { remoteAudioTrackStats: [{ trackSid: 'MT2', ssrc: '2' }] } }));
    assert.deepStrictEqual(alertTypes(), ['high-jitter PA2 MT2 audio']);
  });

  [
    ['a disabled LocalTrack', () => { localTrack.isEnabled = false; }, 'localAudioTrackStats', 'MT1'],
    ['a stopped LocalTrack', () => { localTrack.isStopped = true; }, 'localAudioTrackStats', 'MT1'],
    ['a disabled RemoteTrack', () => { remoteTrack.isEnabled = false; }, 'remoteAudioTrackStats', 'MT2'],
    ['a switched-off RemoteTrack', () => { remoteTrack.isSwitchedOff = true; }, 'remoteAudioTrackStats', 'MT2']
  ].forEach(([description, change, key, trackSid]) => {
    it(`clears and does not raise alerts for ${description}, then evaluates it again from the start`, () => {
      const jittery = () => ({ pc1: { [key]: [{ trackSid, ssrc: '1', jitter: 50 }] } });
      emitSamples(3, jittery);
      assert.strictEqual(manager.alerts.length, 1);

      change();
      emitStats(jittery());
      assert.deepStrictEqual(alertTypes(), []);
      emitSamples(3, jittery);
      assert.deepStrictEqual(alertTypes(), []);

      Object.assign(localTrack, { isEnabled: true, isStopped: false });
      Object.assign(remoteTrack, { isEnabled: true, isSwitchedOff: false });
      emitSamples(2, jittery);
      assert.deepStrictEqual(alertTypes(), []);
      emitStats(jittery());
      assert.strictEqual(manager.alerts.length, 1);
    });
  });

  it('evaluates a resubscribed RemoteTrack from the start, even if its trackSid stayed in the stats', () => {
    const jittery = () => ({ pc1: { remoteAudioTrackStats: [{ trackSid: 'MT2', ssrc: '2', jitter: 50 }] } });
    emitSamples(3, jittery);
    assert.strictEqual(manager.alerts.length, 1);

    const publication = participants.get('PA2').tracks.get('MT2');
    publication.track = null;
    manager.clear('high-jitter', 'PA2', 'MT2');
    emitStats(jittery());

    publication.track = { isEnabled: true, isSwitchedOff: false };
    emitSamples(2, jittery);
    assert.deepStrictEqual(alertTypes(), []);
    emitStats(jittery());
    assert.deepStrictEqual(alertTypes(), ['high-jitter PA2 MT2 audio']);
  });

  it('clears a Track\'s alerts and forgets its samples when the Track is no longer in the stats', () => {
    emitSamples(4, i => ({ pc1: { remoteAudioTrackStats: [
      { trackSid: 'MT2', ssrc: '2', packetsReceived: i * 100, packetsLost: i * 10 }
    ] } }));
    assert.strictEqual(manager.alerts.length, 1);
    emitStats({ pc1: {} });
    assert.deepStrictEqual(alertTypes(), []);
    assert.strictEqual(detector._deltas.size, 0);
  });

  it('ignores entries without a trackSid, or for Tracks that are not published or subscribed', () => {
    participants.get('PA2').tracks.set('MT2', { track: null });
    emitSamples(3, () => ({ pc1: {
      localAudioTrackStats: [{ ssrc: '1', jitter: 50 }, { trackSid: 'MT9', ssrc: '9', jitter: 50 }],
      remoteAudioTrackStats: [{ trackSid: 'MT2', ssrc: '2', jitter: 50 }, { trackSid: 'MT8', ssrc: '8', jitter: 50 }]
    } }));
    assert.deepStrictEqual(alertTypes(), []);
  });

  it('reports each sample\'s changes in one "changed" event', () => {
    const spy = sinon.spy();
    manager.on('changed', spy);
    emitSamples(3, () => ({ pc1: {
      localAudioTrackStats: [{ trackSid: 'MT1', ssrc: '1', roundTripTime: 400, jitter: 50 }],
      remoteAudioTrackStats: [{ trackSid: 'MT2', ssrc: '2', jitter: 50 }]
    } }));
    sinon.assert.calledOnce(spy);
    assert.strictEqual(manager.alerts.length, 3);
  });

  it('stops evaluating stats after #stop', () => {
    detector.stop();
    assert.strictEqual(statsPoller.listenerCount('stats'), 0);
  });
});
