'use strict';

const Hysteresis = require('./hysteresis');
const { findLocalTrack, findRemoteTrack } = require('./findtrack');
const { HIGH_JITTER_MS, HIGH_PACKET_LOSS, HIGH_RTT_MS } = require('./constants');

const ALERTS = [
  Object.assign({ alertType: 'high-packet-loss', metric: 'packetLossRate', isLocalOnly: false }, HIGH_PACKET_LOSS),
  Object.assign({ alertType: 'high-rtt', metric: 'roundTripTime', isLocalOnly: true }, HIGH_RTT_MS),
  Object.assign({ alertType: 'high-jitter', metric: 'jitter', isLocalOnly: false }, HIGH_JITTER_MS)
];

const TRACK_STATS = [
  { key: 'localAudioTrackStats', trackType: 'audio', isLocal: true },
  { key: 'localVideoTrackStats', trackType: 'video', isLocal: true },
  { key: 'remoteAudioTrackStats', trackType: 'audio', isLocal: false },
  { key: 'remoteVideoTrackStats', trackType: 'video', isLocal: false }
];

/**
 * NetworkQualityAlerts raises and clears high-packet-loss, high-rtt and
 * high-jitter for local and remote audio and video Tracks from each stats
 * sample.
 * @internal
 */
class NetworkQualityAlerts {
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
    this._deltas = new Map();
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
    const metricsByTrackSid = this._collectMetrics(stats);
    this._manager.batch(() => {
      metricsByTrackSid.forEach((metrics, trackSid) => this._evaluateTrack(trackSid, metrics));
      this._states.forEach((state, key) => {
        if (!metricsByTrackSid.has(state.trackSid)) {
          this._manager.clear(state.alertType, state.participantSid, state.trackSid);
          this._states.delete(key);
        }
      });
    });
  }

  /**
   * Get each Track's worst value of each metric across its stats entries,
   * which include one per simulcast layer and one per media connection in a
   * Peer-to-Peer Room. In Chrome and Safari, each simulcast layer of a
   * LocalVideoTrack has its own fractionLost, roundTripTime and jitter.
   * @private
   * @param {Map<string, StandardizedStatsResponse>} stats
   * @returns {Map<Track.SID, {isLocal: boolean, isSending: boolean, trackType: string, values: object}>}
   */
  _collectMetrics(stats) {
    const metricsByTrackSid = new Map();
    const deltaKeys = new Set();

    stats.forEach((response, id) => TRACK_STATS.forEach(({ key, trackType, isLocal }) => {
      (response[key] || []).forEach(entry => {
        if (!entry.trackSid) {
          return;
        }
        if (!metricsByTrackSid.has(entry.trackSid)) {
          metricsByTrackSid.set(entry.trackSid, { isLocal, isSending: false, trackType, values: {} });
        }
        const metrics = metricsByTrackSid.get(entry.trackSid);
        const { values } = metrics;
        const deltaKey = `${id}+${entry.trackSid}+${entry.ssrc}`;

        // NOTE: A paused simulcast layer keeps the values of its last RTCP
        // Receiver Report, so skip a layer that sent no packets since the
        // previous sample. The first sample is only a baseline.
        if (isLocal && typeof entry.packetsSent === 'number') {
          const previous = this._deltas.get(deltaKey);
          this._deltas.set(deltaKey, { packetsSent: entry.packetsSent });
          deltaKeys.add(deltaKey);
          if (!previous || entry.packetsSent === previous.packetsSent) {
            return;
          }
        }
        metrics.isSending = true;

        // NOTE: A LocalTrack's fractionLost, roundTripTime, jitter and
        // packetsLost only change when an RTCP Receiver Report arrives (about
        // every 5 s for audio), so consecutive 1 s samples repeat the same
        // Receiver Report, and raiseAfter and clearAfter cover about one
        // Receiver Report for a LocalAudioTrack. A packetsLost delta over 1 s
        // samples is mostly 0. fractionLost is the loss over the last Receiver
        // Report's interval, and holds until the next one.
        if (isLocal && typeof entry.fractionLost === 'number') {
          putWorst(values, 'packetLossRate', entry.fractionLost);
        }
        if (!isLocal && typeof entry.packetsLost === 'number' && typeof entry.packetsReceived === 'number') {
          // NOTE: The loss rate is over the expected packets, which are the
          // packets received plus the packets lost.
          const sample = { packetsLost: entry.packetsLost, packetsExpected: entry.packetsReceived + entry.packetsLost };
          const previous = this._deltas.get(deltaKey);
          this._deltas.set(deltaKey, sample);
          deltaKeys.add(deltaKey);
          // NOTE: The first sample is only a baseline. A sample with no packets
          // expected has no loss rate, since packets lost during an outage are
          // only counted once packets arrive again.
          const packetsExpected = previous ? sample.packetsExpected - previous.packetsExpected : 0;
          if (packetsExpected > 0) {
            putWorst(values, 'packetLossRate', (sample.packetsLost - previous.packetsLost) / packetsExpected);
          }
        }
        if (isLocal && typeof entry.roundTripTime === 'number') {
          putWorst(values, 'roundTripTime', entry.roundTripTime);
        }
        if (typeof entry.jitter === 'number') {
          putWorst(values, 'jitter', entry.jitter);
        }
      });
    }));

    this._deltas.forEach((delta, deltaKey) => {
      if (!deltaKeys.has(deltaKey)) {
        this._deltas.delete(deltaKey);
      }
    });
    return metricsByTrackSid;
  }

  /**
   * @private
   * @param {Track.SID} trackSid
   * @param {{isLocal: boolean, isSending: boolean, trackType: string, values: object}} metrics
   */
  _evaluateTrack(trackSid, { isLocal, isSending, trackType, values }) {
    const found = isLocal
      ? findLocalTrack(this._localParticipant, trackSid)
      : findRemoteTrack(this._participants, trackSid);
    if (!found) {
      return;
    }
    const { participantSid, track } = found;
    const isEvaluated = isLocal
      ? track.isEnabled && !track.isStopped
      : track.isEnabled && !track.isSwitchedOff;

    ALERTS.forEach(({ alertType, metric, isLocalOnly, threshold, raiseAfter, clearAfter }) => {
      if (isLocalOnly && !isLocal) {
        return;
      }
      const key = `${alertType}|${trackSid}`;
      // NOTE: A RemoteTrack can be resubscribed with the same trackSid, so
      // start again from the first sample for a different Track.
      let state = this._states.get(key);
      if (!state || state.track !== track) {
        state = { alertType, participantSid, trackSid, track, hysteresis: new Hysteresis({ raiseAfter, clearAfter }) };
        this._states.set(key, state);
      }
      const { hysteresis } = state;

      // NOTE: A LocalTrack whose simulcast layers all sent no packets since
      // the previous sample counts as under the threshold, so its alerts
      // clear after clearAfter such samples.
      if (!isEvaluated) {
        hysteresis.reset();
      } else if (!isSending) {
        hysteresis.update(false);
      } else if (typeof values[metric] === 'number') {
        hysteresis.update(values[metric] > threshold);
      }

      if (hysteresis.isActive) {
        this._manager.raise({ alertType, severity: 'warning', participantSid, trackSid, trackType });
      } else {
        this._manager.clear(alertType, participantSid, trackSid);
      }
    });
  }
}

/**
 * @param {object} values
 * @param {string} metric
 * @param {number} value
 */
function putWorst(values, metric, value) {
  if (!(metric in values) || value > values[metric]) {
    values[metric] = value;
  }
}

module.exports = NetworkQualityAlerts;
