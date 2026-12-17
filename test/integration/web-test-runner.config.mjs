// Web Test Runner config for the integration tests. It runs bundles that
// scripts/bundleintegration.js builds, one per spec file.
import { createRequire } from 'module';
import { defaultReporter } from '@web/test-runner';
import { webdriverLauncher } from '@web/test-runner-webdriver';

const require = createRequire(import.meta.url);
const { createMintVendorTokenMiddleware, createVendLocallyMiddleware } = require('../lib/vendmiddleware');
const {
  createResultsReporter,
  fromConnect,
  loopbackGuard,
  loopbackUpgradeGuard,
  rewriteAssetPaths
} = require('../../scripts/wtrconfig');

const { BROWSER = 'chrome', CHROME_BIN, CI, FIREFOX_BIN, TEST_STABILITY, WTR_RESULTS_FILE } = process.env;

// TEST_STABILITY=stable leaves out tests tagged @unstable, unstable runs only those,
// and all (or unset) runs everything. Each bundle reports the tests left out as
// skipped (see scripts/bundleintegration.js).
const mochaConfig = {
  stable: { grep: '@unstable', invert: true },
  unstable: { grep: '@unstable' }
}[TEST_STABILITY] || {};

const capabilities = {
  chrome: {
    'browserName': 'chrome',
    'goog:chromeOptions': {
      args: [
        '--autoplay-policy=no-user-gesture-required',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        // karma-chrome-launcher sets these two, and timing-based tests may rely on them.
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding'
      ],
      ...(CHROME_BIN ? { binary: CHROME_BIN } : {})
    },
    // Empty lists keep chromedriver in its loopback-only mode. webdriverio fills in
    // ['*'] and ['0.0.0.0'] only when these are missing.
    'wdio:chromedriverOptions': { allowedIps: [], allowedOrigins: [] },
    'wdio:enforceWebDriverClassic': true
  },
  firefox: {
    'browserName': 'firefox',
    'moz:firefoxOptions': {
      prefs: {
        'media.gstreamer.enabled': false,
        'media.navigator.permission.disabled': true,
        'media.navigator.streams.fake': true,
        'media.autoplay.block-webaudio': false,
        'media.autoplay.enabled.user-gestures-needed': false,
        'media.block-autoplay-until-in-foreground': false,
        'media.getusermedia.insecure.enabled': true,
        'media.devices.insecure.enabled': true,
        // karma-firefox-launcher sets these two, and timing-based tests may rely on them.
        'dom.min_background_timeout_value': 10,
        'dom.max_script_run_time': 0
      },
      ...(FIREFOX_BIN ? { binary: FIREFOX_BIN } : {})
    },
    // The geckodriver npm package listens on 0.0.0.0 by default.
    'wdio:geckodriverOptions': { host: '127.0.0.1' }
  },
  safari: {
    'browserName': 'safari',
    'webkit:WebRTC': { DisableInsecureMediaCapture: true, DisableICECandidateFiltering: true },
    'webkit:alwaysAllowAutoplay': true
  }
}[BROWSER];

if (!capabilities) {
  throw new Error(`Unknown BROWSER: ${BROWSER}`);
}

export default {
  // The dev server listens on every interface whatever this says; loopbackGuard
  // and loopbackUpgradeGuard are what keep other machines out.
  hostname: '127.0.0.1',
  // One WebDriver session loads each test page. Above 1, WTR runs tests in iframes.
  concurrency: 1,
  concurrentBrowsers: 1,
  browserStartTimeout: 120000,
  testsFinishTimeout: 15 * 60 * 1000,
  // CI logs are public; keep the browser console out of them.
  browserLogs: !CI,
  testFramework: { config: mochaConfig },
  middleware: [
    loopbackGuard,
    fromConnect(createMintVendorTokenMiddleware()),
    fromConnect(createVendLocallyMiddleware()),
    rewriteAssetPaths
  ],
  plugins: [loopbackUpgradeGuard()],
  reporters: [
    defaultReporter(),
    ...(WTR_RESULTS_FILE ? [createResultsReporter(WTR_RESULTS_FILE)] : [])
  ],
  browsers: [webdriverLauncher({ logLevel: 'error', capabilities })]
};
