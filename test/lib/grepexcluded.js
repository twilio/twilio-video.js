'use strict';

/**
 * Mark each test that mocha's grep leaves out as pending. Mocha still never runs
 * those tests, or the hooks of a suite left with none, but Web Test Runner then
 * reports them as skipped instead of failed. Call it after the spec has defined
 * its tests and before mocha runs.
 * @param {Mocha} mocha - set up with its grep and invert options
 */
function markGrepExcludedPending(mocha) {
  const { grep, invert } = mocha.options;
  if (!grep) {
    return;
  }
  function walk(suite) {
    suite.tests.forEach(test => {
      // The same test mocha's runner makes before running a test.
      if (grep.test(test.fullTitle()) === Boolean(invert)) {
        test.pending = true;
      }
    });
    suite.suites.forEach(walk);
  }
  walk(mocha.suite);
}

module.exports = { markGrepExcludedPending };
