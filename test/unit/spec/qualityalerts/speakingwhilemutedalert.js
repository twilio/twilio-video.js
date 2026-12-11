'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const sinon = require('sinon');

const QualityAlertManager = require('../../../../lib/qualityalerts/qualityalertmanager');
const SpeakingWhileMutedAlert = require('../../../../lib/qualityalerts/speakingwhilemutedalert');

const SPEECH = 0.1;
const SILENCE = 0.01;

describe('SpeakingWhileMutedAlert', () => {
  let AudioContext;
  let clock;
  let contextOverrides;
  let contexts;
  let detector;
  let level;
  let localParticipant;
  let manager;
  let supported;

  class FakeMediaStream {
    constructor(tracks) {
      this.tracks = tracks;
    }
  }

  function makeMediaStreamTrack(enabled = true) {
    const mediaStreamTrack = {
      clones: [],
      clone: () => {
        const clone = { enabled: mediaStreamTrack.enabled, stop: sinon.spy() };
        mediaStreamTrack.clones.push(clone);
        return clone;
      },
      enabled
    };
    return mediaStreamTrack;
  }

  function makeTrack(id, { isEnabled = true, noiseCancellation = null } = {}) {
    return { id, isEnabled, isStopped: false, mediaStreamTrack: makeMediaStreamTrack(isEnabled), noiseCancellation };
  }

  function publish(track, trackSid = `MT${track.id}`) {
    const publication = { track, trackSid };
    localParticipant._tracks.set(track.id, track);
    localParticipant.audioTracks.set(trackSid, publication);
    localParticipant.emit('trackPublished', publication);
    return publication;
  }

  function unpublish({ track, trackSid }) {
    localParticipant._tracks.delete(track.id);
    localParticipant._signaling.emit('trackRemoved', { sid: trackSid });
    localParticipant.audioTracks.delete(trackSid);
  }

  function setIsEnabled(track, isEnabled) {
    track.isEnabled = isEnabled;
    track.mediaStreamTrack.enabled = isEnabled;
    localParticipant.emit(isEnabled ? 'trackEnabled' : 'trackDisabled', track);
  }

  function samples(n, sampleLevel) {
    level = sampleLevel;
    clock.tick(1000 * n);
  }

  function alerts() {
    return manager.alerts.map(({ alertType, severity, participantSid, trackSid, trackType }) =>
      `${alertType} ${severity} ${participantSid} ${trackSid} ${trackType}`);
  }

  function sourceTracks() {
    return [].concat(...contexts.map(context => context.createMediaStreamSource.args.map(([stream]) => stream.tracks[0])));
  }

  beforeEach(() => {
    clock = sinon.useFakeTimers();
    level = 0;
    contexts = [];
    contextOverrides = {};
    supported = true;
    AudioContext = sinon.spy(function FakeAudioContext() {
      if (!supported) {
        throw new Error('not supported');
      }
      const context = Object.assign({
        state: 'running',
        close: sinon.spy(() => Promise.reject(new Error('closed'))),
        resume: sinon.spy(() => Promise.resolve()),
        createAnalyser: () => ({ getFloatTimeDomainData: samples => samples.fill(level) }),
        createMediaStreamSource: sinon.spy(() => ({ connect: sinon.spy(), disconnect: sinon.spy() }))
      }, contextOverrides);
      contexts.push(context);
      return context;
    });
    manager = new QualityAlertManager();
    localParticipant = Object.assign(new EventEmitter(), {
      _signaling: new EventEmitter(),
      _tracks: new Map(),
      audioTracks: new Map(),
      sid: 'PA0'
    });
  });

  afterEach(() => {
    if (detector) {
      detector.stop();
      detector = null;
    }
    clock.restore();
  });

  function createDetector(options = {}) {
    detector = new SpeakingWhileMutedAlert(manager, localParticipant, Object.assign({ AudioContext, MediaStream: FakeMediaStream }, options));
  }

  it('does not read the microphone while a published LocalAudioTrack is enabled', () => {
    publish(makeTrack('0'));
    publish(makeTrack('1', { isEnabled: false }));
    createDetector();
    samples(5, SPEECH);
    sinon.assert.notCalled(AudioContext);
    assert.deepStrictEqual(alerts(), []);
  });

  it('does not read the microphone while no LocalAudioTrack is published', () => {
    createDetector();
    sinon.assert.notCalled(AudioContext);
  });

  it('raises a Participant-level warning after 3 samples with speech while all published LocalAudioTracks are disabled, and clears it after 3 without', () => {
    publish(makeTrack('0', { isEnabled: false }));
    createDetector();
    samples(2, SPEECH);
    assert.deepStrictEqual(alerts(), []);
    samples(1, SPEECH);
    assert.deepStrictEqual(alerts(), ['speaking-while-muted warning PA0 null null']);
    samples(2, SILENCE);
    assert.deepStrictEqual(alerts(), ['speaking-while-muted warning PA0 null null']);
    samples(1, SILENCE);
    assert.deepStrictEqual(alerts(), []);
  });

  it('reads an enabled clone of the MediaStreamTrack, and stops it and closes the AudioContext as soon as a LocalAudioTrack is enabled, clearing the alert', () => {
    const track = makeTrack('0');
    publish(track);
    createDetector();
    setIsEnabled(track, false);
    const [clone] = track.mediaStreamTrack.clones;
    assert.deepStrictEqual(sourceTracks(), [clone]);
    assert.strictEqual(clone.enabled, true);
    samples(3, SPEECH);
    assert.deepStrictEqual(alerts(), ['speaking-while-muted warning PA0 null null']);

    setIsEnabled(track, true);
    sinon.assert.calledOnce(clone.stop);
    sinon.assert.calledOnce(contexts[0].close);
    assert.deepStrictEqual(alerts(), []);
    samples(3, SPEECH);
    assert.deepStrictEqual(alerts(), []);
  });

  it('uses a new AudioContext each time all published LocalAudioTracks are disabled', () => {
    const track = makeTrack('0', { isEnabled: false });
    publish(track);
    createDetector();
    setIsEnabled(track, true);
    setIsEnabled(track, false);
    sinon.assert.calledTwice(AudioContext);
    sinon.assert.calledOnce(contexts[0].close);
    sinon.assert.notCalled(contexts[1].close);
  });

  it('reads a clone of the processed MediaStreamTrack with noise cancellation', () => {
    const sourceTrack = { enabled: true };
    const track = makeTrack('0', { isEnabled: false, noiseCancellation: { sourceTrack } });
    publish(track);
    createDetector();
    assert.deepStrictEqual(sourceTracks(), track.mediaStreamTrack.clones);
    assert.strictEqual(track.mediaStreamTrack.clones.length, 1);
  });

  [
    ['creating the source', { createMediaStreamSource: () => { throw new Error('not supported'); } }],
    ['reading the analyser', { createAnalyser: () => ({}) }]
  ].forEach(([step, overrides]) => {
    it(`stops the clone and closes the AudioContext, without throwing, when ${step} fails`, () => {
      Object.assign(contextOverrides, overrides);
      const track = makeTrack('0');
      publish(track);
      createDetector();
      setIsEnabled(track, false);
      sinon.assert.calledOnce(track.mediaStreamTrack.clones[0].stop);
      sinon.assert.calledOnce(contexts[0].close);
      samples(3, SPEECH);
      assert.deepStrictEqual(alerts(), []);
    });
  });

  it('waits until every published LocalAudioTrack is disabled', () => {
    const track0 = makeTrack('0', { isEnabled: false });
    const track1 = makeTrack('1');
    publish(track0);
    publish(track1);
    createDetector();
    sinon.assert.notCalled(AudioContext);
    setIsEnabled(track1, false);
    sinon.assert.calledOnce(AudioContext);
  });

  it('reads the new MediaStreamTrack after a LocalAudioTrack is restarted, starting again from the first sample', () => {
    const track = makeTrack('0', { isEnabled: false });
    publish(track);
    createDetector();
    samples(2, SPEECH);
    const oldMediaStreamTrack = track.mediaStreamTrack;

    track.mediaStreamTrack = makeMediaStreamTrack(false);
    localParticipant.emit('trackStarted', track);
    sinon.assert.calledOnce(oldMediaStreamTrack.clones[0].stop);
    sinon.assert.calledOnce(contexts[0].close);
    assert.deepStrictEqual(sourceTracks(), [oldMediaStreamTrack.clones[0], track.mediaStreamTrack.clones[0]]);
    samples(2, SPEECH);
    assert.deepStrictEqual(alerts(), []);
    samples(1, SPEECH);
    assert.deepStrictEqual(alerts(), ['speaking-while-muted warning PA0 null null']);
  });

  it('does not read a stopped LocalAudioTrack', () => {
    const track = makeTrack('0', { isEnabled: false });
    publish(track);
    createDetector();
    samples(3, SPEECH);
    track.isStopped = true;
    localParticipant.emit('trackStopped', track);
    sinon.assert.calledOnce(track.mediaStreamTrack.clones[0].stop);
    assert.deepStrictEqual(alerts(), []);
  });

  it('stops reading at the next sample when the MediaStreamTrack is stopped directly, which emits no event', () => {
    const track = makeTrack('0', { isEnabled: false });
    publish(track);
    createDetector();
    samples(3, SPEECH);
    track.isStopped = true;
    samples(1, SPEECH);
    sinon.assert.calledOnce(track.mediaStreamTrack.clones[0].stop);
    assert.deepStrictEqual(alerts(), []);
  });

  it('leaves out a stopped LocalAudioTrack that is still enabled', () => {
    const stopped = makeTrack('0');
    stopped.isStopped = true;
    const track = makeTrack('1', { isEnabled: false });
    publish(stopped);
    publish(track);
    createDetector();
    assert.deepStrictEqual(sourceTracks(), track.mediaStreamTrack.clones);
  });

  it('stops reading and clears the alert when the last LocalAudioTrack is unpublished', () => {
    const track = makeTrack('0', { isEnabled: false });
    const publication = publish(track);
    createDetector();
    samples(3, SPEECH);
    unpublish(publication);
    sinon.assert.calledOnce(track.mediaStreamTrack.clones[0].stop);
    assert.deepStrictEqual(alerts(), []);
  });

  it('starts reading when an already disabled LocalAudioTrack is published, and raises the alert', () => {
    createDetector();
    const track = makeTrack('0', { isEnabled: false });
    publish(track);
    assert.deepStrictEqual(sourceTracks(), track.mediaStreamTrack.clones);
    assert.strictEqual(track.mediaStreamTrack.clones.length, 1);
    samples(3, SPEECH);
    assert.deepStrictEqual(alerts(), ['speaking-while-muted warning PA0 null null']);
  });

  it('keeps reading the same LocalAudioTrack, and keeps the alert, when another disabled LocalAudioTrack is published', () => {
    const track = makeTrack('0', { isEnabled: false });
    publish(track);
    createDetector();
    samples(3, SPEECH);
    publish(makeTrack('1', { isEnabled: false }));
    sinon.assert.calledOnce(AudioContext);
    assert.deepStrictEqual(sourceTracks(), track.mediaStreamTrack.clones);
    sinon.assert.notCalled(track.mediaStreamTrack.clones[0].stop);
    assert.deepStrictEqual(alerts(), ['speaking-while-muted warning PA0 null null']);
  });

  it('starts reading after reconnecting', () => {
    createDetector();
    const track = makeTrack('0', { isEnabled: false });
    localParticipant._tracks.set(track.id, track);
    localParticipant.audioTracks.set('MT0', { track, trackSid: 'MT0' });
    localParticipant.emit('reconnected');
    assert.deepStrictEqual(sourceTracks(), track.mediaStreamTrack.clones);
  });

  it('resumes the AudioContext at each sample while it is not running, counting those samples as without speech', () => {
    contextOverrides.state = 'suspended';
    contextOverrides.resume = sinon.spy(() => new Promise(() => {}));
    publish(makeTrack('0', { isEnabled: false }));
    createDetector();
    const [audioContext] = contexts;
    sinon.assert.calledOnce(audioContext.resume);
    samples(3, SPEECH);
    sinon.assert.callCount(audioContext.resume, 4);
    assert.deepStrictEqual(alerts(), []);
    audioContext.state = 'running';
    samples(3, SPEECH);
    sinon.assert.callCount(audioContext.resume, 4);
    assert.deepStrictEqual(alerts(), ['speaking-while-muted warning PA0 null null']);
  });

  it('clears the alert after 3 samples while the AudioContext is no longer running', () => {
    publish(makeTrack('0', { isEnabled: false }));
    createDetector();
    samples(3, SPEECH);
    contexts[0].state = 'interrupted';
    samples(2, SPEECH);
    assert.deepStrictEqual(alerts(), ['speaking-while-muted warning PA0 null null']);
    samples(1, SPEECH);
    assert.deepStrictEqual(alerts(), []);
  });

  it('reads only the MediaStreamTrack for the latest state when the application enables a LocalAudioTrack as the alert clears', () => {
    const track = makeTrack('0', { isEnabled: false });
    publish(track);
    createDetector();
    samples(3, SPEECH);
    manager.once('changed', () => setIsEnabled(track, true));
    track.mediaStreamTrack = makeMediaStreamTrack(false);
    localParticipant.emit('trackStarted', track);
    assert.strictEqual(track.mediaStreamTrack.clones.length, 1);
    sinon.assert.calledOnce(track.mediaStreamTrack.clones[0].stop);
    contexts.forEach(context => sinon.assert.calledOnce(context.close));
  });

  it('measures the RMS level, so a short sound in a sample is not speech', () => {
    contextOverrides.createAnalyser = () => ({ getFloatTimeDomainData: samples => { samples.fill(0); samples[0] = 1; } });
    publish(makeTrack('0', { isEnabled: false }));
    createDetector();
    samples(5, null);
    assert.deepStrictEqual(alerts(), []);
  });

  it('does nothing where Web Audio is not supported', () => {
    const track = makeTrack('0', { isEnabled: false });
    publish(track);
    createDetector({ AudioContext: null });
    samples(3, SPEECH);
    assert.deepStrictEqual(track.mediaStreamTrack.clones, []);
    assert.deepStrictEqual(alerts(), []);
  });

  it('does nothing without an AudioContext', () => {
    supported = false;
    publish(makeTrack('0', { isEnabled: false }));
    createDetector();
    samples(3, SPEECH);
    assert.deepStrictEqual(alerts(), []);
  });

  it('stops reading and closes the AudioContext on stop, without clearing the alert', () => {
    const track = makeTrack('0', { isEnabled: false });
    publish(track);
    createDetector();
    samples(3, SPEECH);
    detector.stop();
    detector = null;
    sinon.assert.calledOnce(track.mediaStreamTrack.clones[0].stop);
    sinon.assert.calledOnce(contexts[0].close);
    setIsEnabled(track, true);
    assert.deepStrictEqual(alerts(), ['speaking-while-muted warning PA0 null null']);
  });
});
