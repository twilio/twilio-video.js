'use strict';

// Each test, and the tagged suite's hook, throws when it runs under the
// TEST_STABILITY mode that should leave it out, so the file passes only if
// stable runs just the untagged test and unstable runs just the tagged ones.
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
