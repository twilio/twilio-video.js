'use strict';

function keyOf({ alertType, participantSid, trackSid }) {
  return `${alertType}|${participantSid}|${trackSid}`;
}

/**
 * Call Quality Alert telemetry events
 * @internal
 */
class QualityAlertEvents {
  /**
   * @param {import('../telemetry')} telemetry - The telemetry instance
   */
  constructor(telemetry) {
    this._telemetry = telemetry;
  }

  /**
   * Publish the alerts raised, changed in severity or cleared between two
   * sets of Call Quality Alerts.
   * @param {ReadonlyArray<QualityAlert>} currentAlerts
   * @param {ReadonlyArray<QualityAlert>} previousAlerts
   * @returns {void}
   */
  changed(currentAlerts, previousAlerts) {
    const previousByKey = new Map(previousAlerts.map(alert => [keyOf(alert), alert]));
    const currentKeys = new Set(currentAlerts.map(keyOf));

    // NOTE: A raised alert's level is its severity, so a severity change is
    // published as another raised event.
    currentAlerts.forEach(alert => {
      const previous = previousByKey.get(keyOf(alert));
      if (!previous || previous.severity !== alert.severity) {
        this._telemetry[alert.severity]({ group: 'quality-warning-raised', name: 'quality-warning', payload: toPayload(alert) });
      }
    });
    previousAlerts.forEach(alert => {
      if (!currentKeys.has(keyOf(alert))) {
        this._telemetry.info({ group: 'quality-warning-cleared', name: 'quality-warning', payload: toPayload(alert) });
      }
    });
  }
}

function toPayload({ alertType, participantSid, trackSid, trackType }) {
  return Object.assign(
    { alertType },
    participantSid ? { participantSid } : {},
    trackSid ? { trackSid, trackType } : {}
  );
}

module.exports = QualityAlertEvents;
