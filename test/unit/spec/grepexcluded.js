'use strict';

const assert = require('assert');
const Mocha = require('mocha');

const { markGrepExcludedPending } = require('../../lib/grepexcluded');

// A mocha instance holding the tagged tests the integration specs have: one tagged
// directly, one under a tagged suite, and one untagged.
function mochaWithTests(options) {
  const mocha = new Mocha(options);
  const suite = Mocha.Suite.create(mocha.suite, 'reconnection');
  suite.addTest(new Mocha.Test('untagged', () => {}));
  suite.addTest(new Mocha.Test('tagged (@unstable)', () => {}));
  const taggedSuite = Mocha.Suite.create(suite, 'tagged suite (@unstable)');
  taggedSuite.addTest(new Mocha.Test('child', () => {}));
  return mocha;
}

function pendingTitles(mocha) {
  const titles = [];
  function walk(suite) {
    suite.tests.filter(test => test.isPending()).forEach(test => titles.push(test.fullTitle()));
    suite.suites.forEach(walk);
  }
  walk(mocha.suite);
  return titles;
}

describe('markGrepExcludedPending', () => {
  it('marks the tests an inverted grep leaves out', () => {
    const mocha = mochaWithTests({ grep: '@unstable', invert: true });
    markGrepExcludedPending(mocha);
    assert.deepStrictEqual(pendingTitles(mocha), [
      'reconnection tagged (@unstable)',
      'reconnection tagged suite (@unstable) child'
    ]);
  });

  it('marks the tests a grep leaves out', () => {
    const mocha = mochaWithTests({ grep: '@unstable' });
    markGrepExcludedPending(mocha);
    assert.deepStrictEqual(pendingTitles(mocha), ['reconnection untagged']);
  });

  it('marks nothing without a grep', () => {
    const mocha = mochaWithTests({});
    markGrepExcludedPending(mocha);
    assert.deepStrictEqual(pendingTitles(mocha), []);
  });
});
