'use strict';

const { writeFileSync } = require('fs');

const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_HOST = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

function isLocalRequest(req) {
  return LOOPBACK_ADDRESSES.has(req.socket.remoteAddress) && LOCAL_HOST.test(req.headers.host || '');
}

/**
 * Koa middleware that answers 403 unless the request came over loopback with a
 * local Host header, and refuses the dev server's /__wds-outside-root__/ paths
 * and requests a browser marks as coming from another site. The dev server
 * listens on every interface even with hostname 127.0.0.1, serves the repo
 * root and its parent folders, and serves any absolute path under
 * /__web-test-runner__/test-framework/. A page on another site in the user's
 * browser reaches it over loopback with a local Host, and can load a file as
 * a script. Put it first.
 */
function loopbackGuard(ctx, next) {
  const site = ctx.req.headers['sec-fetch-site'];
  if (!isLocalRequest(ctx.req) ||
      ctx.path.startsWith('/__wds-outside-root__/') ||
      (site !== undefined && site !== 'same-origin' && site !== 'none')) {
    ctx.status = 403;
    return undefined;
  }
  return next();
}

/**
 * Wrap a connect-style (req, res, next) middleware for koa. When the middleware
 * answers, koa is told to leave the response alone.
 * @param {function} middleware
 * @returns {function} koa middleware
 */
function fromConnect(middleware) {
  return async (ctx, next) => {
    let calledNext = false;
    await new Promise(resolve => {
      ctx.res.on('finish', resolve);
      middleware(ctx.req, ctx.res, () => {
        calledNext = true;
        resolve();
      });
    });
    if (calledNext) {
      await next();
      return;
    }
    ctx.respond = false;
  };
}

/**
 * Koa middleware that serves the paths the specs use under Karma from the files
 * in test/.
 */
function rewriteAssetPaths(ctx, next) {
  if (ctx.url.startsWith('/static/')) {
    ctx.url = `/test${ctx.url}`;
  } else if (ctx.url.startsWith('/noisecancellation/')) {
    ctx.url = `/test/assets${ctx.url}`;
  }
  return next();
}

function firstStackFrame(stack) {
  const frame = (stack || '').split('\n').find(line => /^\s+at /.test(line));
  return frame ? ` ${frame.trim()}` : '';
}

/**
 * A Web Test Runner reporter that writes the run's results to `file` as JSON:
 * `{ passed, failed, skipped, notRun, sessionErrors, failedNames }`.
 *
 * WTR reports a test that never ran, such as one after a failed `before` hook,
 * as neither passed nor skipped, with no error. Those count as not run, not
 * failed. Hook failures, and a browser that fails to start, reach WTR only as
 * session errors, without the hook's title, so each session error is listed in
 * `failedNames` as `session error: <message>` with its first stack frame.
 * @param {string} file
 */
function createResultsReporter(file) {
  return {
    onTestRunFinished({ sessions }) {
      const results = { passed: 0, failed: 0, skipped: 0, notRun: 0, sessionErrors: 0, failedNames: [] };
      const walk = (suite, path) => {
        suite.tests.forEach(test => {
          if (test.skipped) {
            results.skipped++;
          } else if (test.passed) {
            results.passed++;
          } else if (test.error) {
            results.failed++;
            results.failedNames.push(path.concat(test.name).join(' > '));
          } else {
            results.notRun++;
          }
        });
        suite.suites.forEach(child => walk(child, path.concat(child.name)));
      };
      sessions.forEach(session => {
        const errors = session.errors || [];
        results.sessionErrors += errors.length;
        errors.forEach(error => {
          results.failedNames.push(`session error: ${error.message}${firstStackFrame(error.stack)}`);
        });
        if (session.testResults) {
          walk(session.testResults, []);
        }
      });
      writeFileSync(file, JSON.stringify(results, null, 2));
    }
  };
}

/**
 * Dev server plugin that drops WebSocket upgrades unless they came over
 * loopback with a local Host header and, when a browser sent one, a local
 * Origin. Upgrades bypass koa middleware, so loopbackGuard never sees them.
 * The listener goes first, and the dev server's WebSocket handler ignores a
 * destroyed socket.
 * @returns {object} dev server plugin
 */
function loopbackUpgradeGuard() {
  return {
    name: 'loopback-upgrade-guard',
    serverStart({ server }) {
      server.prependListener('upgrade', (req, socket) => {
        const { origin } = req.headers;
        if (!isLocalRequest(req) || (origin !== undefined && !LOCAL_ORIGIN.test(origin))) {
          socket.destroy();
        }
      });
    }
  };
}

module.exports = { createResultsReporter, fromConnect, loopbackGuard, loopbackUpgradeGuard, rewriteAssetPaths };
