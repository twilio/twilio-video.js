'use strict';

const { CONNECTION_SLOW_ERROR_MS, CONNECTION_SLOW_MS } = require('./constants');

/**
 * ConnectionSlowAlert raises connection-slow as a warning, then as an error,
 * when connecting takes too long, and clears it once the signaling connection
 * and, if one is expected, a media connection are established.
 * @internal
 */
class ConnectionSlowAlert {
  /**
   * @param {QualityAlertManager} qualityAlertManager
   */
  constructor(qualityAlertManager) {
    this._manager = qualityAlertManager;
    this._roomSignaling = null;
    this._timeouts = [];
    this._onChange = () => this._maybeFinish();
  }

  /**
   * Start timing, once the local Tracks are acquired.
   */
  start() {
    this._timeouts = [
      setTimeout(() => this._raise('warning'), CONNECTION_SLOW_MS),
      setTimeout(() => this._raise('error'), CONNECTION_SLOW_ERROR_MS)
    ];
  }

  /**
   * Finish when a media connection is established, or when none is expected.
   * @param {RoomSignaling} roomSignaling
   */
  onSignalingConnected(roomSignaling) {
    this._roomSignaling = roomSignaling;
    roomSignaling.on('iceConnectionStateChanged', this._onChange);
    roomSignaling.on('participantDisconnected', this._onChange);
    this._maybeFinish();
  }

  /**
   * Stop timing and watching, without clearing the alert.
   */
  stop() {
    this._timeouts.forEach(clearTimeout);
    if (this._roomSignaling) {
      this._roomSignaling.removeListener('iceConnectionStateChanged', this._onChange);
      this._roomSignaling.removeListener('participantDisconnected', this._onChange);
    }
  }

  /**
   * @private
   */
  _maybeFinish() {
    const { iceConnectionState, mediaRegion, participants } = this._roomSignaling;
    // NOTE: Only a Group Room has a media region. A Peer-to-Peer Room has a
    // media connection to connect to only while other Participants are in it.
    const isMediaExpected = !!mediaRegion || participants.size > 0;
    if (!isMediaExpected || ['connected', 'completed'].includes(iceConnectionState)) {
      this._finish();
    }
  }

  /**
   * @private
   */
  _finish() {
    this.stop();
    this._manager.clear('connection-slow');
  }

  /**
   * @private
   * @param {'warning'|'error'} severity
   */
  _raise(severity) {
    this._manager.raise({ alertType: 'connection-slow', severity });
  }
}

module.exports = ConnectionSlowAlert;
