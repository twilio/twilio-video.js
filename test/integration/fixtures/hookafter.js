'use strict';

// Must fail, although its only test passes. Run by scripts/wtrfixtures.js.
describe('after hook fixture', () => {
  after(() => {
    throw new Error('after hook fixture threw');
  });

  it('passes', () => {});
});
