'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');

const LocalAudioTrackStoppedAlert = require('../../../../lib/qualityalerts/localaudiotrackstoppedalert');
const QualityAlertManager = require('../../../../lib/qualityalerts/qualityalertmanager');

describe('LocalAudioTrackStoppedAlert', () => {
  let manager;
  let localParticipant;
  let detector;

  function makePublication(trackSid, { kind = 'audio', isEndedUnexpectedly = false } = {}) {
    const track = Object.assign(new EventEmitter(), { _isEndedUnexpectedly: isEndedUnexpectedly });
    return { kind, track, trackSid };
  }

  function publish(publication) {
    localParticipant.audioTracks.set(publication.trackSid, publication);
    localParticipant.emit('trackPublished', publication);
  }

  function unpublish({ trackSid }) {
    localParticipant.audioTracks.delete(trackSid);
    localParticipant._signaling.emit('trackRemoved', { sid: trackSid });
  }

  function setIsEndedUnexpectedly({ track }, isEndedUnexpectedly) {
    track._isEndedUnexpectedly = isEndedUnexpectedly;
    track.emit('endedUnexpectedlyChanged');
  }

  function alerts() {
    return manager.alerts.map(({ alertType, severity, participantSid, trackSid, trackType }) =>
      `${alertType} ${severity} ${participantSid} ${trackSid} ${trackType}`);
  }

  beforeEach(() => {
    manager = new QualityAlertManager();
    localParticipant = Object.assign(new EventEmitter(), {
      _signaling: new EventEmitter(),
      audioTracks: new Map(),
      sid: 'PA0'
    });
  });

  afterEach(() => {
    if (detector) {
      detector.stop();
      detector = null;
    }
  });

  it('raises an error for a published LocalAudioTrack that ended unexpectedly, and clears it when it no longer is', () => {
    const publication = makePublication('MT0');
    localParticipant.audioTracks.set('MT0', publication);
    detector = new LocalAudioTrackStoppedAlert(manager, localParticipant);
    assert.deepStrictEqual(alerts(), []);

    setIsEndedUnexpectedly(publication, true);
    assert.deepStrictEqual(alerts(), ['local-audio-track-stopped error PA0 MT0 audio']);

    setIsEndedUnexpectedly(publication, false);
    assert.deepStrictEqual(alerts(), []);
  });

  it('raises at once for a LocalAudioTrack that ended unexpectedly before the Room was created', () => {
    localParticipant.audioTracks.set('MT0', makePublication('MT0', { isEndedUnexpectedly: true }));
    detector = new LocalAudioTrackStoppedAlert(manager, localParticipant);
    assert.deepStrictEqual(alerts(), ['local-audio-track-stopped error PA0 MT0 audio']);
  });

  it('watches a LocalAudioTrack published later, and raises at once if it ended unexpectedly before it was published', () => {
    detector = new LocalAudioTrackStoppedAlert(manager, localParticipant);
    const publication = makePublication('MT0');
    publish(publication);
    publish(makePublication('MT1', { isEndedUnexpectedly: true }));
    assert.deepStrictEqual(alerts(), ['local-audio-track-stopped error PA0 MT1 audio']);

    setIsEndedUnexpectedly(publication, true);
    assert.deepStrictEqual(alerts(), [
      'local-audio-track-stopped error PA0 MT1 audio',
      'local-audio-track-stopped error PA0 MT0 audio'
    ]);
  });

  it('watches a LocalAudioTrack once when "trackPublished" is emitted for one it already watches', () => {
    const publication = makePublication('MT0');
    localParticipant.audioTracks.set('MT0', publication);
    detector = new LocalAudioTrackStoppedAlert(manager, localParticipant);
    localParticipant.emit('trackPublished', publication);
    assert.strictEqual(publication.track.listenerCount('endedUnexpectedlyChanged'), 1);
  });

  it('does not watch a LocalAudioTrack that was unpublished before "trackPublished" was emitted', () => {
    detector = new LocalAudioTrackStoppedAlert(manager, localParticipant);
    const publication = makePublication('MT0', { isEndedUnexpectedly: true });
    localParticipant.emit('trackPublished', publication);
    assert.strictEqual(publication.track.listenerCount('endedUnexpectedlyChanged'), 0);
    assert.deepStrictEqual(alerts(), []);
  });

  it('watches a LocalAudioTrack published while reconnecting when the LocalParticipant reconnects', () => {
    detector = new LocalAudioTrackStoppedAlert(manager, localParticipant);
    const publication = makePublication('MT0', { isEndedUnexpectedly: true });
    localParticipant.audioTracks.set('MT0', publication);
    assert.deepStrictEqual(alerts(), []);

    localParticipant.emit('reconnected');
    assert.deepStrictEqual(alerts(), ['local-audio-track-stopped error PA0 MT0 audio']);
    localParticipant.emit('reconnected');
    assert.strictEqual(publication.track.listenerCount('endedUnexpectedlyChanged'), 1);
  });

  it('ignores LocalVideoTracks', () => {
    detector = new LocalAudioTrackStoppedAlert(manager, localParticipant);
    const publication = makePublication('MT0', { kind: 'video', isEndedUnexpectedly: true });
    localParticipant.emit('trackPublished', publication);
    assert.strictEqual(publication.track.listenerCount('endedUnexpectedlyChanged'), 0);
    assert.deepStrictEqual(alerts(), []);
  });

  it('stops watching a LocalAudioTrack when it is unpublished', () => {
    detector = new LocalAudioTrackStoppedAlert(manager, localParticipant);
    const publication = makePublication('MT0');
    publish(publication);
    unpublish(publication);
    assert.strictEqual(publication.track.listenerCount('endedUnexpectedlyChanged'), 0);
    setIsEndedUnexpectedly(publication, true);
    assert.deepStrictEqual(alerts(), []);
  });

  it('stops watching after #stop, without clearing the alerts', () => {
    const publication = makePublication('MT0', { isEndedUnexpectedly: true });
    localParticipant.audioTracks.set('MT0', publication);
    detector = new LocalAudioTrackStoppedAlert(manager, localParticipant);
    detector.stop();
    assert.strictEqual(publication.track.listenerCount('endedUnexpectedlyChanged'), 0);
    assert.strictEqual(localParticipant.listenerCount('trackPublished'), 0);
    assert.strictEqual(localParticipant.listenerCount('reconnected'), 0);
    assert.strictEqual(localParticipant._signaling.listenerCount('trackRemoved'), 0);
    setIsEndedUnexpectedly(publication, false);
    assert.deepStrictEqual(alerts(), ['local-audio-track-stopped error PA0 MT0 audio']);
  });
});
