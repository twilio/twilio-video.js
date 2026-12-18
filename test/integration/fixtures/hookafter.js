'use strict';

// scripts/wtrrunfile.js must fail this file although its only test passes.
describe('after hook fixture', () => {
  after(() => {
    throw new Error('after hook fixture threw');
  });

  it('passes', () => {});
});
