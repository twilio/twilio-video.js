'use strict';

const assert = require('assert');

const Hysteresis = require('../../../../lib/qualityalerts/hysteresis');

describe('Hysteresis', () => {
  let hysteresis;

  beforeEach(() => {
    hysteresis = new Hysteresis({ raiseAfter: 3, clearAfter: 2 });
  });

  function update(samples) {
    return samples.map(sample => hysteresis.update(sample));
  }

  it('is initially inactive', () => {
    assert.strictEqual(hysteresis.isActive, false);
  });

  it('becomes active after raiseAfter consecutive samples meet the condition', () => {
    assert.deepStrictEqual(update([true, true, true]), [false, false, true]);
  });

  it('restarts the count when a sample does not meet the condition', () => {
    assert.deepStrictEqual(update([true, true, false, true, true, true]), [false, false, false, false, false, true]);
  });

  it('becomes inactive after clearAfter consecutive samples do not meet the condition', () => {
    update([true, true, true]);
    assert.deepStrictEqual(update([false, true, false, false]), [true, true, true, false]);
  });

  it('#reset makes it inactive immediately and restarts the count', () => {
    update([true, true, true]);
    hysteresis.reset();
    assert.strictEqual(hysteresis.isActive, false);
    assert.deepStrictEqual(update([true, true, true]), [false, false, true]);
  });
});
