'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');

const ConstantAudioLevelAlerts = require('../../../../lib/qualityalerts/constantaudiolevelalerts');
const QualityAlertManager = require('../../../../lib/qualityalerts/qualityalertmanager');

describe('ConstantAudioLevelAlerts', () => {
  let manager;
  let statsPoller;
  let localTrack;
  let remoteTrack;
  let el;
  let localParticipant;
  let participants;
  let detector;

  beforeEach(() => {
    manager = new QualityAlertManager();
    statsPoller = new EventEmitter();
    localTrack = { isEnabled: true, isStopped: false };
    el = { paused: false };
    remoteTrack = { isEnabled: true, isSwitchedOff: false, _attachments: new Set([el]) };
    localParticipant = { sid: 'PA1', tracks: new Map([['MT1', { track: localTrack }]]) };
    participants = new Map([['PA2', { sid: 'PA2', tracks: new Map([['MT2', { track: remoteTrack }]]) }]]);
    detector = new ConstantAudioLevelAlerts(manager, statsPoller, localParticipant, participants);
  });

  function local(level) {
    return { pc1: { localAudioTrackStats: [{ trackSid: 'MT1', audioInputLevel: level }] } };
  }

  function remote(level) {
    return { pc1: { remoteAudioTrackStats: [{ trackSid: 'MT2', audioOutputLevel: level }] } };
  }

  function emitStats(responses) {
    statsPoller.emit('stats', new Map(Object.entries(responses)));
  }

  function emitSamples(count, makeResponses) {
    for (let i = 1; i <= count; i++) {
      emitStats(makeResponses(i));
    }
  }

  function alerts() {
    return manager.alerts.map(({ alertType, severity, participantSid, trackSid, trackType }) =>
      `${alertType} ${severity} ${participantSid} ${trackSid} ${trackType}`);
  }

  [
    ['constant-audio-input-level', 'a LocalAudioTrack', local, 'PA1 MT1'],
    ['constant-audio-output-level', 'a played RemoteAudioTrack', remote, 'PA2 MT2']
  ].forEach(([alertType, description, makeResponses, sids]) => {
    it(`raises ${alertType} for ${description}, with its Participant's sid, after a baseline and 10 samples of the same level, and clears it after 5 samples of a changing level`, () => {
      emitSamples(10, () => makeResponses(0));
      assert.deepStrictEqual(alerts(), []);
      emitStats(makeResponses(0));
      assert.deepStrictEqual(alerts(), [`${alertType} warning ${sids} audio`]);

      emitSamples(4, i => makeResponses(i * 100));
      assert.deepStrictEqual(alerts(), [`${alertType} warning ${sids} audio`]);
      emitStats(makeResponses(500));
      assert.deepStrictEqual(alerts(), []);
    });

    it(`raises ${alertType} for ${description} whose level changes by no more than 1 %`, () => {
      emitSamples(11, i => makeResponses(i % 2 ? 1000 : 1010));
      assert.deepStrictEqual(alerts(), [`${alertType} warning ${sids} audio`]);
    });

    it(`raises nothing for ${description} whose level changes by more than 1 %`, () => {
      emitSamples(20, i => makeResponses(i % 2 ? 1000 : 1011));
      assert.deepStrictEqual(alerts(), []);
    });

    it(`raises nothing for ${description} whose level changes from zero`, () => {
      emitSamples(20, i => makeResponses(i % 2));
      assert.deepStrictEqual(alerts(), []);
    });
  });

  function raise(makeResponses) {
    emitSamples(11, () => makeResponses(0));
    assert.strictEqual(alerts().length, 1);
  }

  [
    ['disabled', () => { localTrack.isEnabled = false; }],
    ['stopped', () => { localTrack.isStopped = true; }]
  ].forEach(([state, setState]) => {
    it(`clears constant-audio-input-level at the next sample when the LocalAudioTrack is ${state}, and starts again from a baseline`, () => {
      raise(local);
      setState();
      emitSamples(20, () => local(0));
      assert.deepStrictEqual(alerts(), []);

      localTrack.isEnabled = true;
      localTrack.isStopped = false;
      emitSamples(10, () => local(0));
      assert.deepStrictEqual(alerts(), []);
      emitStats(local(0));
      assert.strictEqual(alerts().length, 1);
    });
  });

  [
    ['disabled', () => { remoteTrack.isEnabled = false; }],
    ['switched off', () => { remoteTrack.isSwitchedOff = true; }],
    ['paused', () => { el.paused = true; }],
    ['detached', () => { remoteTrack._attachments.clear(); }]
  ].forEach(([state, setState]) => {
    it(`clears constant-audio-output-level at the next sample when the RemoteAudioTrack is ${state}`, () => {
      raise(remote);
      setState();
      emitSamples(20, () => remote(0));
      assert.deepStrictEqual(alerts(), []);
    });
  });

  it('raises constant-audio-output-level while any of the RemoteAudioTrack\'s attached elements is playing', () => {
    el.paused = true;
    remoteTrack._attachments.add({ paused: false });
    raise(remote);
  });

  it('uses the first level for a LocalAudioTrack with an entry per media connection', () => {
    emitSamples(11, i => ({
      pc1: { localAudioTrackStats: [{ trackSid: 'MT1' }] },
      pc2: { localAudioTrackStats: [{ trackSid: 'MT1', audioInputLevel: 0 }] },
      pc3: { localAudioTrackStats: [{ trackSid: 'MT1', audioInputLevel: i }] }
    }));
    assert.deepStrictEqual(alerts(), ['constant-audio-input-level warning PA1 MT1 audio']);
  });

  it('starts again from the first sample for a RemoteAudioTrack resubscribed with the same trackSid', () => {
    raise(remote);
    const resubscribed = Object.assign({}, remoteTrack);
    participants.get('PA2').tracks.get('MT2').track = resubscribed;
    emitStats(remote(0));
    assert.deepStrictEqual(alerts(), []);
  });

  it('keeps a Track\'s alert when a sample has no level, and compares the next level with the last one', () => {
    raise(local);
    emitStats({ pc1: { localAudioTrackStats: [{ trackSid: 'MT1' }] } });
    emitSamples(4, i => local(i));
    assert.strictEqual(alerts().length, 1);
    emitStats({ pc1: { localAudioTrackStats: [{ trackSid: 'MT1' }] } });
    emitStats(local(5));
    assert.deepStrictEqual(alerts(), []);
  });

  it('raises nothing when no sample has a level, as on Firefox', () => {
    emitSamples(20, () => ({ pc1: {
      localAudioTrackStats: [{ trackSid: 'MT1' }],
      remoteAudioTrackStats: [{ trackSid: 'MT2' }]
    } }));
    assert.deepStrictEqual(alerts(), []);
  });

  it('clears a Track\'s alert and forgets its levels when the Track is no longer in the stats', () => {
    raise(remote);
    emitStats({ pc1: {} });
    assert.deepStrictEqual(alerts(), []);
    emitSamples(10, () => remote(0));
    assert.deepStrictEqual(alerts(), []);
  });

  it('ignores entries without a trackSid or for unknown Tracks', () => {
    emitSamples(11, () => ({ pc1: {
      localAudioTrackStats: [{ audioInputLevel: 0 }, { trackSid: 'MT3', audioInputLevel: 0 }],
      remoteAudioTrackStats: [{ trackSid: 'MT4', audioOutputLevel: 0 }]
    } }));
    assert.deepStrictEqual(alerts(), []);
  });

  it('stops evaluating stats after #stop', () => {
    detector.stop();
    assert.strictEqual(statsPoller.listenerCount('stats'), 0);
  });
});
