'use strict';

const { EventEmitter } = require('events');

function keyOf(alertType, participantSid, trackSid) {
  return `${alertType}|${participantSid || ''}|${trackSid || ''}`;
}

/**
 * QualityAlertManager keeps the active Call Quality Alerts. Detectors raise
 * and clear alerts; the manager emits "changed" with the alerts after and
 * before each change.
 * @internal
 * @emits QualityAlertManager#changed
 */
class QualityAlertManager extends EventEmitter {
  constructor() {
    super();
    this._active = new Map();
    this._reported = Object.freeze([]);
    this._batchDepth = 0;
    this._isHeld = false;
    this._isStopped = false;
  }

  /**
   * The alerts last reported in a "changed" event.
   * @returns {ReadonlyArray<QualityAlert>}
   */
  get alerts() {
    return this._reported;
  }

  /**
   * Raise an alert, or change the severity of an active alert.
   * @param {object} alert
   * @param {string} alert.alertType
   * @param {'info'|'warning'|'error'} alert.severity
   * @param {?string} [alert.participantSid=null]
   * @param {?string} [alert.trackSid=null]
   * @param {?('audio'|'video')} [alert.trackType=null]
   */
  raise({ alertType, severity, participantSid = null, trackSid = null, trackType = null }) {
    if (this._isStopped) {
      return;
    }
    const key = keyOf(alertType, participantSid, trackSid);
    const existing = this._active.get(key);
    if (existing && existing.severity === severity) {
      return;
    }
    this._active.set(key, Object.freeze({
      alertType,
      severity,
      timestamp: existing ? existing.timestamp : new Date().toISOString(),
      participantSid,
      trackSid,
      trackType: trackSid ? trackType : null
    }));
    this._flush();
  }

  /**
   * Clear an alert. Does nothing if it is not active.
   * @param {string} alertType
   * @param {?string} [participantSid=null]
   * @param {?string} [trackSid=null]
   */
  clear(alertType, participantSid = null, trackSid = null) {
    if (this._isStopped) {
      return;
    }
    if (this._active.delete(keyOf(alertType, participantSid, trackSid))) {
      this._flush();
    }
  }

  /**
   * Clear every alert about a Participant.
   * @param {string} participantSid
   */
  clearParticipant(participantSid) {
    this._clearWhere(alert => alert.participantSid === participantSid);
  }

  /**
   * Clear every alert about a Track.
   * @param {string} trackSid
   */
  clearTrack(trackSid) {
    this._clearWhere(alert => alert.trackSid === trackSid);
  }

  /**
   * Make several changes and report them in one "changed" event.
   * @param {function(): void} fn
   */
  batch(fn) {
    this._batchDepth++;
    try {
      fn();
    } finally {
      this._batchDepth--;
      this._flush();
    }
  }

  /**
   * Hold changes until {@link QualityAlertManager#release} is called.
   */
  hold() {
    this._isHeld = true;
  }

  /**
   * Report the net change since {@link QualityAlertManager#hold} in one event.
   */
  release() {
    this._isHeld = false;
    this._flush();
  }

  /**
   * Stop reporting changes. {@link QualityAlertManager#alerts} keeps its last
   * value.
   */
  stop() {
    this._isStopped = true;
    this._active.clear();
  }

  /**
   * @private
   */
  _clearWhere(predicate) {
    if (this._isStopped) {
      return;
    }
    let didClear = false;
    this._active.forEach((alert, key) => {
      if (predicate(alert)) {
        this._active.delete(key);
        didClear = true;
      }
    });
    if (didClear) {
      this._flush();
    }
  }

  /**
   * @private
   */
  _flush() {
    if (this._isStopped || this._isHeld || this._batchDepth > 0) {
      return;
    }
    const previous = this._reported;
    const previousByKey = new Map(previous.map(alert =>
      [keyOf(alert.alertType, alert.participantSid, alert.trackSid), alert]));

    // NOTE: An alert cleared and raised again while changes were held keeps
    // the timestamp it was last reported with.
    this._active.forEach((alert, key) => {
      const reported = previousByKey.get(key);
      if (reported && reported.timestamp !== alert.timestamp) {
        this._active.set(key, Object.freeze(Object.assign({}, alert, { timestamp: reported.timestamp })));
      }
    });

    const isUnchanged = previous.length === this._active.size
      && Array.from(this._active).every(([key, alert]) => {
        const reported = previousByKey.get(key);
        return reported && reported.severity === alert.severity;
      });
    if (isUnchanged) {
      return;
    }

    this._reported = Object.freeze(Array.from(this._active.values()));
    this.emit('changed', this._reported, previous);
  }
}

/**
 * @event QualityAlertManager#changed
 * @param {ReadonlyArray<QualityAlert>} currentAlerts
 * @param {ReadonlyArray<QualityAlert>} previousAlerts
 */

module.exports = QualityAlertManager;
