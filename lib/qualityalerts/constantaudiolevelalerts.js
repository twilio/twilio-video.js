'use strict';

const Hysteresis = require('./hysteresis');
const { findLocalTrack, findRemoteTrack } = require('./findtrack');
const { CONSTANT_AUDIO_INPUT_LEVEL, CONSTANT_AUDIO_OUTPUT_LEVEL } = require('./constants');

const ALERTS = [
  Object.assign({ alertType: 'constant-audio-input-level', key: 'localAudioTrackStats', level: 'audioInputLevel', isLocal: true }, CONSTANT_AUDIO_INPUT_LEVEL),
  Object.assign({ alertType: 'constant-audio-output-level', key: 'remoteAudioTrackStats', level: 'audioOutputLevel', isLocal: false }, CONSTANT_AUDIO_OUTPUT_LEVEL)
];

/**
 * ConstantAudioLevelAlerts raises and clears constant-audio-input-level for
 * LocalAudioTracks and constant-audio-output-level for RemoteAudioTracks from
 * each stats sample. A Track's audio level is constant in a sample when it
 * differs from the level in the previous sample by no more than the
 * threshold, a fraction of the larger of the two levels, as when a microphone
 * is stuck at zero or sends a constant tone.
 * @internal
 */
class ConstantAudioLevelAlerts {
  /**
   * @param {QualityAlertManager} qualityAlertManager
   * @param {StatsPoller} statsPoller
   * @param {LocalParticipant} localParticipant
   * @param {Map<Participant.SID, RemoteParticipant>} participants
   */
  constructor(qualityAlertManager, statsPoller, localParticipant, participants) {
    this._manager = qualityAlertManager;
    this._statsPoller = statsPoller;
    this._localParticipant = localParticipant;
    this._participants = participants;
    this._states = new Map();
    this._onStats = stats => this._evaluate(stats);
    statsPoller.on('stats', this._onStats);
  }

  /**
   * Stop evaluating stats.
   */
  stop() {
    this._statsPoller.removeListener('stats', this._onStats);
  }

  /**
   * @private
   * @param {Map<string, StandardizedStatsResponse>} stats
   */
  _evaluate(stats) {
    // NOTE: In a Peer-to-Peer Room, a LocalAudioTrack has an entry for each
    // media connection, so use the first level, which comes from the same
    // media connection from sample to sample. Firefox does not report the
    // level of received audio, so constant-audio-output-level is not raised
    // there.
    const levels = new Map();
    stats.forEach(response => ALERTS.forEach(alert => {
      (response[alert.key] || []).forEach(entry => {
        if (!entry.trackSid) {
          return;
        }
        const level = typeof entry[alert.level] === 'number' ? entry[alert.level] : null;
        const found = levels.get(entry.trackSid);
        if (!found || found.level === null) {
          levels.set(entry.trackSid, { alert, level });
        }
      });
    }));

    this._manager.batch(() => {
      levels.forEach(({ alert, level }, trackSid) => this._evaluateTrack(trackSid, alert, level));
      this._states.forEach((state, trackSid) => {
        if (!levels.has(trackSid)) {
          this._manager.clear(state.alertType, state.participantSid, trackSid);
          this._states.delete(trackSid);
        }
      });
    });
  }

  /**
   * @private
   * @param {Track.SID} trackSid
   * @param {object} alert
   * @param {?number} level
   */
  _evaluateTrack(trackSid, { alertType, isLocal, threshold, raiseAfter, clearAfter }, level) {
    const found = isLocal
      ? findLocalTrack(this._localParticipant, trackSid)
      : findRemoteTrack(this._participants, trackSid);
    if (!found) {
      return;
    }
    const { participantSid, track } = found;

    // NOTE: A RemoteTrack can be resubscribed with the same trackSid, so
    // start again from the first sample for a different Track.
    let state = this._states.get(trackSid);
    if (!state || state.track !== track) {
      state = { alertType, participantSid, track, hysteresis: new Hysteresis({ raiseAfter, clearAfter }), level: null };
      this._states.set(trackSid, state);
    }
    const { hysteresis } = state;

    const isEvaluated = isLocal
      ? track.isEnabled && !track.isStopped
      : track.isEnabled && !track.isSwitchedOff && isPlayed(track);
    if (!isEvaluated) {
      hysteresis.reset();
      state.level = null;
    } else if (level !== null) {
      // NOTE: The first level, and the first after the Track is evaluated
      // again, is only a baseline.
      if (state.level !== null) {
        // NOTE: A constant tone's level varies slightly once it is decoded, so
        // compare within a fraction of the level.
        hysteresis.update(Math.abs(level - state.level) <= threshold * Math.max(level, state.level));
      }
      state.level = level;
    }

    if (hysteresis.isActive) {
      this._manager.raise({ alertType, severity: 'warning', participantSid, trackSid, trackType: 'audio' });
    } else {
      this._manager.clear(alertType, participantSid, trackSid);
    }
  }
}

/**
 * Whether a RemoteAudioTrack is being played: at least one element attached
 * with attach is playing.
 * @param {RemoteAudioTrack} track
 * @returns {boolean}
 */
function isPlayed(track) {
  for (const el of track._attachments) {
    if (!el.paused) {
      return true;
    }
  }
  return false;
}

module.exports = ConstantAudioLevelAlerts;
