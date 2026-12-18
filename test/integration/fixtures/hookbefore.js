'use strict';

// Must fail: WTR reports the failed hook only as a session error.
// Run by scripts/wtrfixtures.js.
describe('before hook fixture', () => {
  before(() => {
    throw new Error('before hook fixture threw');
  });

  it('never runs', () => {});
});
