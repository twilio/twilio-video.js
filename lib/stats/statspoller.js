'use strict';

const { EventEmitter } = require('events');

/**
 * StatsPoller calls getStats() on an interval and emits the result, so that
 * Insights and Call Quality Alerts share one stats collection.
 * @internal
 * @emits StatsPoller#stats
 */
class StatsPoller extends EventEmitter {
  /**
   * Create a StatsPoller.
   * @param {{getStats: function(): Promise<*>}} statsSource
   * @param {number} intervalMs
   */
  constructor(statsSource, intervalMs) {
    super();
    this._statsSource = statsSource;
    this._intervalMs = intervalMs;
    this._interval = null;
    this._isPending = false;
  }

  /**
   * Start polling. Does nothing if already started.
   */
  start() {
    if (this._interval) {
      return;
    }
    this._interval = setInterval(() => this._poll(), this._intervalMs);
  }

  /**
   * Stop polling. A getStats() call already in progress does not emit.
   */
  stop() {
    if (this._interval) {
      clearInterval(this._interval);
      this._interval = null;
    }
  }

  /**
   * @private
   */
  async _poll() {
    if (this._isPending) {
      return;
    }
    this._isPending = true;
    let stats;
    try {
      stats = await this._statsSource.getStats();
    } catch {
      // Stats collection failures are expected occasionally.
      return;
    } finally {
      this._isPending = false;
    }
    if (this._interval) {
      this.emit('stats', stats);
    }
  }
}

/**
 * @event StatsPoller#stats
 * @param {*} stats - The result of getStats()
 */

module.exports = StatsPoller;
