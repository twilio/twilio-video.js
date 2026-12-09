'use strict';

const ALERT_TYPE = 'local-audio-track-stopped';

/**
 * LocalAudioTrackStoppedAlert raises local-audio-track-stopped for each
 * published LocalAudioTrack whose MediaStreamTrack ended unexpectedly, and
 * clears it when the LocalAudioTrack is restarted or the application stops it.
 * Unpublishing clears it through {@link QualityAlertManager#clearTrack}.
 * @internal
 */
class LocalAudioTrackStoppedAlert {
  /**
   * @param {QualityAlertManager} qualityAlertManager
   * @param {LocalParticipant} localParticipant
   */
  constructor(qualityAlertManager, localParticipant) {
    this._manager = qualityAlertManager;
    this._localParticipant = localParticipant;
    this._unwatches = new Map();
    this._onTrackPublished = publication => this._watch(publication);
    this._onTrackRemoved = trackSignaling => this._unwatch(trackSignaling.sid);
    this._watchAll = () => this._manager.batch(() => localParticipant.audioTracks.forEach(this._onTrackPublished));

    localParticipant.on('trackPublished', this._onTrackPublished);
    // NOTE: "trackPublished" is not emitted for a LocalAudioTrack published
    // while the LocalParticipant is reconnecting.
    localParticipant.on('reconnected', this._watchAll);
    localParticipant._signaling.on('trackRemoved', this._onTrackRemoved);
    this._watchAll();
  }

  /**
   * Stop watching, without clearing the alerts.
   */
  stop() {
    this._localParticipant.removeListener('trackPublished', this._onTrackPublished);
    this._localParticipant.removeListener('reconnected', this._watchAll);
    this._localParticipant._signaling.removeListener('trackRemoved', this._onTrackRemoved);
    this._unwatches.forEach(unwatch => unwatch());
    this._unwatches.clear();
  }

  /**
   * @private
   * @param {LocalTrackPublication} publication
   */
  _watch(publication) {
    const { track, trackSid } = publication;
    // NOTE: "trackPublished" is emitted asynchronously, so the
    // LocalAudioTrackPublication may already be watched or unpublished.
    if (this._unwatches.has(trackSid) || this._localParticipant.audioTracks.get(trackSid) !== publication) {
      return;
    }
    const update = () => {
      if (track._isEndedUnexpectedly) {
        this._manager.raise({
          alertType: ALERT_TYPE,
          severity: 'error',
          participantSid: this._localParticipant.sid,
          trackSid,
          trackType: 'audio'
        });
      } else {
        this._manager.clear(ALERT_TYPE, this._localParticipant.sid, trackSid);
      }
    };
    track.on('endedUnexpectedlyChanged', update);
    this._unwatches.set(trackSid, () => track.removeListener('endedUnexpectedlyChanged', update));
    update();
  }

  /**
   * @private
   * @param {?string} trackSid
   */
  _unwatch(trackSid) {
    const unwatch = this._unwatches.get(trackSid);
    if (unwatch) {
      unwatch();
      this._unwatches.delete(trackSid);
    }
  }
}

module.exports = LocalAudioTrackStoppedAlert;
