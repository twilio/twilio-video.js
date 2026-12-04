'use strict';

/**
 * Hysteresis decides whether a threshold-based alert is active from
 * consecutive samples: the condition must hold for raiseAfter samples in a row
 * to raise the alert, and must not hold for clearAfter samples in a row to
 * clear it.
 * @internal
 */
class Hysteresis {
  /**
   * @param {object} options
   * @param {number} options.raiseAfter
   * @param {number} options.clearAfter
   */
  constructor({ raiseAfter, clearAfter }) {
    this._raiseAfter = raiseAfter;
    this._clearAfter = clearAfter;
    this._count = 0;
    this._isActive = false;
  }

  /**
   * Whether the alert is active.
   * @returns {boolean}
   */
  get isActive() {
    return this._isActive;
  }

  /**
   * Add a sample.
   * @param {boolean} conditionMet
   * @returns {boolean} Whether the alert is active
   */
  update(conditionMet) {
    if (conditionMet === this._isActive) {
      this._count = 0;
      return this._isActive;
    }
    this._count++;
    if (this._count >= (this._isActive ? this._clearAfter : this._raiseAfter)) {
      this._isActive = !this._isActive;
      this._count = 0;
    }
    return this._isActive;
  }

  /**
   * Make the alert inactive immediately, as when a state change clears it.
   */
  reset() {
    this._count = 0;
    this._isActive = false;
  }
}

module.exports = Hysteresis;
