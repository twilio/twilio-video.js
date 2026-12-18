'use strict';

// scripts/wtrrunfile.js must fail this file: WTR reports the failed hook only as a
// session error, and the test it blocks as neither passed nor failed.
describe('before hook fixture', () => {
  before(() => {
    throw new Error('before hook fixture threw');
  });

  it('never runs', () => {});
});
