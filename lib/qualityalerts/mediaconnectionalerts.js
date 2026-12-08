'use strict';

/**
 * MediaConnectionAlerts raises and clears ice-connectivity-lost and
 * dtls-handshake-failure. Each alert is active while the alert's condition
 * holds on any of the Room's media connections.
 * @internal
 */
class MediaConnectionAlerts {
  /**
   * @param {QualityAlertManager} qualityAlertManager
   * @param {PeerConnectionManager} peerConnectionManager
   */
  constructor(qualityAlertManager, peerConnectionManager) {
    this._qualityAlertManager = qualityAlertManager;
    this._peerConnectionManager = peerConnectionManager;
    this._iceDisconnected = new Set();
    this._dtlsFailed = new Set();
    this._unwatches = new Map();
    this._onPeerConnectionCreated = peerConnection => this._watch(peerConnection);
    peerConnectionManager.on('peerConnectionCreated', this._onPeerConnectionCreated);
    // NOTE: The first media connection can be created before the Room.
    peerConnectionManager._peerConnections.forEach(peerConnection => this._watch(peerConnection));
  }

  /**
   * Stop watching the media connections.
   */
  stop() {
    this._peerConnectionManager.removeListener('peerConnectionCreated', this._onPeerConnectionCreated);
    this._unwatches.forEach(unwatch => unwatch());
  }

  /**
   * @private
   * @param {PeerConnectionV2} peerConnection
   */
  _watch(peerConnection) {
    const onIceConnectionStateChanged = () => {
      const { iceConnectionState } = peerConnection;
      if (iceConnectionState === 'disconnected') {
        this._iceDisconnected.add(peerConnection);
      } else if (['connected', 'completed'].includes(iceConnectionState)) {
        this._iceDisconnected.delete(peerConnection);
      }
      this._update();
    };

    // NOTE: This is the same test RoomSignaling uses for 53407 "Media connection
    // failed due to DTLS handshake failure".
    const onConnectionStateChanged = () => {
      if (peerConnection.connectionState === 'failed'
        && !['disconnected', 'failed'].includes(peerConnection.iceConnectionState)) {
        this._dtlsFailed.add(peerConnection);
        this._update();
      }
    };

    const onStateChanged = state => {
      // NOTE: #stop can run in an earlier listener for the same event, such as
      // when closing this media connection disconnects the Room.
      if (state === 'closed' && this._unwatches.has(peerConnection)) {
        this._unwatches.get(peerConnection)();
        this._iceDisconnected.delete(peerConnection);
        this._dtlsFailed.delete(peerConnection);
        this._update();
      }
    };

    const unwatch = () => {
      peerConnection.removeListener('iceConnectionStateChanged', onIceConnectionStateChanged);
      peerConnection.removeListener('connectionStateChanged', onConnectionStateChanged);
      peerConnection.removeListener('stateChanged', onStateChanged);
      this._unwatches.delete(peerConnection);
    };

    peerConnection.on('iceConnectionStateChanged', onIceConnectionStateChanged);
    peerConnection.on('connectionStateChanged', onConnectionStateChanged);
    peerConnection.on('stateChanged', onStateChanged);
    this._unwatches.set(peerConnection, unwatch);
    this._qualityAlertManager.batch(() => {
      onIceConnectionStateChanged();
      onConnectionStateChanged();
    });
  }

  /**
   * @private
   */
  _update() {
    this._qualityAlertManager.batch(() => {
      [['ice-connectivity-lost', this._iceDisconnected], ['dtls-handshake-failure', this._dtlsFailed]]
        .forEach(([alertType, peerConnections]) => {
          if (peerConnections.size > 0) {
            this._qualityAlertManager.raise({ alertType, severity: 'warning' });
          } else {
            this._qualityAlertManager.clear(alertType);
          }
        });
    });
  }
}

module.exports = MediaConnectionAlerts;
