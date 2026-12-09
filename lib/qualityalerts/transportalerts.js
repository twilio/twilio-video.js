'use strict';

/**
 * TransportAlerts raises and clears media-connection-tcp-tls and
 * turn-relay-in-use from each media connection's active ICE candidate pair in
 * each stats sample. Each alert is active while the alert's condition holds on
 * any of the Room's media connections, and takes the highest severity among
 * them.
 * @internal
 */
class TransportAlerts {
  /**
   * @param {QualityAlertManager} qualityAlertManager
   * @param {StatsPoller} statsPoller
   */
  constructor(qualityAlertManager, statsPoller) {
    this._qualityAlertManager = qualityAlertManager;
    this._statsPoller = statsPoller;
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
    let isTcp = false;
    let isRelay = false;
    let isRelayOverTcpOrTls = false;

    stats.forEach(({ activeIceCandidatePair }) => {
      const { localCandidate, remoteCandidate } = activeIceCandidatePair || {};
      if (!localCandidate) {
        return;
      }
      const isLocalRelay = localCandidate.candidateType === 'relay';
      isTcp = isTcp || localCandidate.protocol === 'tcp';
      isRelay = isRelay || isLocalRelay || (!!remoteCandidate && remoteCandidate.candidateType === 'relay');
      isRelayOverTcpOrTls = isRelayOverTcpOrTls || (isLocalRelay && isRelayOverTcpOrTlsCandidate(localCandidate));
    });

    const severities = {
      'media-connection-tcp-tls': isTcp || isRelayOverTcpOrTls ? 'warning' : null,
      'turn-relay-in-use': isRelay ? (isRelayOverTcpOrTls ? 'warning' : 'info') : null
    };
    this._qualityAlertManager.batch(() => {
      Object.entries(severities).forEach(([alertType, severity]) => {
        if (severity) {
          this._qualityAlertManager.raise({ alertType, severity });
        } else {
          this._qualityAlertManager.clear(alertType);
        }
      });
    });
  }
}

/**
 * Whether a local relay candidate reaches the TURN server over TCP or TLS.
 * @param {StandardizedLocalIceCandidateStatsReport} localCandidate
 * @returns {boolean}
 */
function isRelayOverTcpOrTlsCandidate({ relayProtocol, url }) {
  if (relayProtocol) {
    return ['tcp', 'tls'].includes(relayProtocol);
  }
  if (!url) {
    return false;
  }
  // NOTE: Safari does not report relayProtocol, so read it from the TURN
  // server's URL: TLS for a "turns:" URL, whatever its "transport" parameter,
  // or else the "transport" parameter, which defaults to UDP.
  return /^turns:/i.test(url) || /[?&]transport=tcp\b/i.test(url);
}

module.exports = TransportAlerts;
