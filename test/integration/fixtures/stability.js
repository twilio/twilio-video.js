'use strict';

// Each test and hook throws under the TEST_STABILITY mode that should leave it
// out. Run by scripts/wtrfixtures.js.
function throwUnder(mode) {
  if (process.env.TEST_STABILITY === mode) {
    throw new Error(`ran under TEST_STABILITY=${mode}`);
  }
}

describe('stability fixture', () => {
  it('stable test', () => throwUnder('unstable'));

  it('flaky test (@unstable)', () => throwUnder('stable'));

  describe('unstable suite (@unstable)', () => {
    before(() => throwUnder('stable'));

    it('inner test', () => throwUnder('stable'));
  });
});
