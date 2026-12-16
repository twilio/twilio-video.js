'use strict';

const assert = require('assert');
const sinon = require('sinon');
const mock = require('mock-require');

const LocalAudioTrack = require('../../../../../lib/media/track/localaudiotrack');
const Document = require('../../../../lib/document');
const log = require('../../../../lib/fakelog');
const { fakeGetUserMedia, FakeMediaStreamTrack: MediaStreamTrack } = require('../../../../lib/fakemediastream');
const { defer } = require('../../../../../lib/util');

describe('LocalAudioTrack workaroundWebKitBug1208516', () => {
  let addEventListenerStub;
  let removeEventListenerStub;

  before(() => {
    global.document = global.document || new Document();
    addEventListenerStub = sinon.spy(document, 'addEventListener');
    removeEventListenerStub = sinon.spy(document, 'removeEventListener');
  });

  after(() => {
    addEventListenerStub.restore();
    removeEventListenerStub.restore();
    if (global.document instanceof Document) {
      delete global.document;
    }
  });

  describe('constructor', () => {
    context('when called without workaroundWebKitBug1208516', () => {
      it('does not register for document visibility change', () => {
        document.visibilityState = 'visible';
        const track = createLocalAudioTrack();
        assert(track instanceof LocalAudioTrack);
        sinon.assert.callCount(document.addEventListener, 0);
      });
    });

    context('when called with workaroundWebKitBug1208516', () => {
      let localAudioTrack = null;
      before(() => {
        document.visibilityState = 'visible';
        localAudioTrack = createLocalAudioTrack({ workaroundWebKitBug1208516: true });
        assert(localAudioTrack instanceof LocalAudioTrack);
      });

      after(() => {
        addEventListenerStub.resetHistory();
        removeEventListenerStub.resetHistory();
      });

      it('registers for document visibility change', () => {
        sinon.assert.callCount(document.addEventListener, 1);
        sinon.assert.calledWith(document.addEventListener, 'visibilitychange');
        sinon.assert.callCount(document.removeEventListener, 0);
      });

      it('when document becomes visible and track is ended, calls setMediaStreamTrack on all senders', async () => {
        document.visibilityState = 'visible';
        localAudioTrack.mediaStreamTrack.readyState = 'ended';

        const replaceTrackPromises = [];

        // create two fake RTCRtpSender
        const senders = [1, 2].map(() => {
          const deferred = defer();
          replaceTrackPromises.push(deferred.promise);
          return {
            track: 'foo', // track is replaced only when sender.track is not falsy.
            replaceTrack: sinon.spy(() => {
              deferred.resolve();
              return Promise.resolve();
            })
          };
        });

        // setup senders
        senders.forEach(sender => localAudioTrack._trackSender.addSender(sender));
        assert(replaceTrackPromises.length === senders.length);

        document.emit('visibilitychange', document.visibilityState);
        await Promise.all(replaceTrackPromises);
      });

      it('un-registers for document visibility change when track is stopped', () => {
        sinon.assert.callCount(document.addEventListener, 1);
        sinon.assert.calledWith(document.addEventListener, 'visibilitychange');
        sinon.assert.callCount(document.removeEventListener, 0);

        localAudioTrack.stop();
        sinon.assert.callCount(document.removeEventListener, 1);
      });
    });
  });
});

describe('LocalAudioTrack with noise cancellation', () => {
  describe('._isEndedUnexpectedly', () => {
    let noiseCancellation;
    let track;

    before(() => {
      global.document = global.document || new Document();
    });

    after(() => {
      if (global.document instanceof Document) {
        delete global.document;
      }
    });

    beforeEach(() => {
      noiseCancellation = {
        sourceTrack: new MediaStreamTrack('audio'),
        reacquireTrack(reacquire) {
          return reacquire().then(sourceTrack => {
            this.sourceTrack = sourceTrack;
            return new MediaStreamTrack('audio');
          });
        },
        stop() {
          this.sourceTrack.stop();
        }
      };
      track = createLocalAudioTrack({
        defaultDeviceCaptureMode: 'manual',
        isCreatedByCreateLocalTracks: true,
        noiseCancellation
      });
    });

    it('becomes true when the source MediaStreamTrack ends while the processed one stays live', () => {
      noiseCancellation.sourceTrack.stop();
      assert.strictEqual(track.mediaStreamTrack.readyState, 'live');
      assert.strictEqual(track._isEndedUnexpectedly, true);
    });

    it('watches the new source MediaStreamTrack after a restart, and not the old one', async () => {
      const oldSourceTrack = noiseCancellation.sourceTrack;
      oldSourceTrack.stop();
      await track.restart();
      assert.strictEqual(track._isEndedUnexpectedly, false);

      oldSourceTrack.dispatchEvent({ type: 'ended', target: oldSourceTrack });
      assert.strictEqual(track._isEndedUnexpectedly, false);

      noiseCancellation.sourceTrack.stop();
      assert.strictEqual(track._isEndedUnexpectedly, true);
    });

    it('becomes true when the new source MediaStreamTrack ends before the restart watches it', async () => {
      const { reacquireTrack } = noiseCancellation;
      noiseCancellation.reacquireTrack = function(reacquire) {
        return reacquireTrack.call(this, () => reacquire().then(sourceTrack => {
          sourceTrack.stop();
          return sourceTrack;
        }));
      };
      await track.restart();
      assert.strictEqual(track._isEndedUnexpectedly, true);
    });

    it('stays false when the application stops the track while the restart is pending', async () => {
      const changed = sinon.spy();
      track.on('endedUnexpectedlyChanged', changed);
      const { _trackSender: trackSender } = track;
      const { setMediaStreamTrack } = trackSender;
      trackSender.setMediaStreamTrack = mediaStreamTrack => {
        track.stop();
        return setMediaStreamTrack.call(trackSender, mediaStreamTrack);
      };
      await track.restart();
      assert.strictEqual(noiseCancellation.sourceTrack.readyState, 'ended');
      assert.strictEqual(track.mediaStreamTrack.readyState, 'ended');
      assert.strictEqual(track.isStopped, true);
      assert.strictEqual(track._isEndedUnexpectedly, false);
      sinon.assert.notCalled(changed);
    });

    it('stops noise cancellation, with the re-acquired source MediaStreamTrack, when the application stops the track while getUserMedia is pending', async () => {
      const gUMPending = defer();
      const { reacquireTrack } = noiseCancellation;
      noiseCancellation.reacquireTrack = function(reacquire) {
        return reacquireTrack.call(this, () => gUMPending.promise.then(reacquire));
      };
      const stop = sinon.spy(noiseCancellation, 'stop');
      const promise = track.restart();
      track.stop();
      stop.resetHistory();
      gUMPending.resolve();
      await promise;
      sinon.assert.calledOnce(stop);
      assert.strictEqual(noiseCancellation.sourceTrack.readyState, 'ended');
      assert.strictEqual(track.isStopped, true);
    });

    it('stops the superseded re-acquired source MediaStreamTrack when the track is restarted again while getUserMedia is pending', async () => {
      const gUMPending = defer();
      const { reacquireTrack } = noiseCancellation;
      let reacquireCalls = 0;
      noiseCancellation.reacquireTrack = function(reacquire) {
        return reacquireTrack.call(this, ++reacquireCalls === 1 ? () => gUMPending.promise.then(reacquire) : reacquire);
      };
      const stop = sinon.spy(noiseCancellation, 'stop');
      const promise = track.restart();
      const promise2 = track.restart();
      gUMPending.resolve();
      const firstSourceTrack = await promise.then(() => noiseCancellation.sourceTrack);
      // NOTE: The later restart's re-acquire owns the noise cancellation processor.
      sinon.assert.notCalled(stop);
      await promise2;
      assert.strictEqual(firstSourceTrack.readyState, 'ended');
      assert.notStrictEqual(noiseCancellation.sourceTrack, firstSourceTrack);
      assert.strictEqual(noiseCancellation.sourceTrack.readyState, 'live');
      assert.strictEqual(track.isStopped, false);
      assert.strictEqual(track._isEndedUnexpectedly, false);
    });

    it('does not re-acquire for a restart that was superseded before the previous re-acquire settled', async () => {
      const gUMPending = defer();
      const { reacquireTrack } = noiseCancellation;
      let reacquireCalls = 0;
      noiseCancellation.reacquireTrack = function(reacquire) {
        reacquireCalls++;
        return reacquireTrack.call(this, () => gUMPending.promise.then(reacquire));
      };
      const promise = track.restart();
      const promise2 = track.restart();
      track.stop();
      gUMPending.resolve();
      await Promise.all([promise, promise2]);
      assert.strictEqual(reacquireCalls, 1);
      assert.strictEqual(noiseCancellation.sourceTrack.readyState, 'ended');
      assert.strictEqual(track.isStopped, true);
    });

    it('stays false when the application stops the track, which stops the source MediaStreamTrack', () => {
      const changed = sinon.spy();
      track.on('endedUnexpectedlyChanged', changed);
      track.stop();
      assert.strictEqual(track._isEndedUnexpectedly, false);
      sinon.assert.notCalled(changed);
    });

    it('becomes false when the application stops the track after the source MediaStreamTrack ended', () => {
      noiseCancellation.sourceTrack.stop();
      track.stop();
      assert.strictEqual(track._isEndedUnexpectedly, false);
    });
  });
});

describe('LocalAudioTrack#stop while restarting for a default device change', () => {
  const newDefaultDevices = [{ deviceId: 'new-mic', groupId: 'new-group', kind: 'audioinput', label: 'New Mic' }];
  let deviceChangeListeners;
  let mediaDevices;
  let track;

  before(() => {
    global.document = global.document || new Document();
  });

  after(() => {
    if (global.document instanceof Document) {
      delete global.document;
    }
  });

  beforeEach(() => {
    deviceChangeListeners = new Set();
    ({ mediaDevices } = navigator);
    navigator.mediaDevices = Object.assign({}, mediaDevices, {
      addEventListener: (event, listener) => deviceChangeListeners.add(listener),
      removeEventListener: (event, listener) => deviceChangeListeners.delete(listener)
    });
  });

  afterEach(() => {
    navigator.mediaDevices = mediaDevices;
  });

  it('does not watch for default device changes again when the application stops the track during the restart', async () => {
    const gUMCalled = defer();
    const gUMPending = defer();
    track = createLocalAudioTrack({
      enumerateDevices: () => Promise.resolve(newDefaultDevices),
      getUserMedia: constraints => {
        gUMCalled.resolve();
        return gUMPending.promise.then(() => fakeGetUserMedia(constraints));
      },
      isCreatedByCreateLocalTracks: true
    });
    const restartDefaultDevice = sinon.spy(track, '_restartDefaultDevice');
    assert.strictEqual(deviceChangeListeners.size, 1);
    track._onDeviceChange();
    await gUMCalled.promise;
    track.stop();
    assert.strictEqual(deviceChangeListeners.size, 0);
    gUMPending.resolve();
    await restartDefaultDevice.returnValues[0];
    assert.strictEqual(deviceChangeListeners.size, 0);
    assert.strictEqual(track.isStopped, true);
  });

  it('keeps the application\'s constraints when it restarts the track during the restart', async () => {
    const gUMCalled = defer();
    const gUMPending = defer();
    track = createLocalAudioTrack({
      enumerateDevices: () => Promise.resolve(newDefaultDevices),
      getUserMedia: constraints => {
        gUMCalled.resolve();
        return gUMPending.promise.then(() => fakeGetUserMedia(constraints));
      },
      isCreatedByCreateLocalTracks: true
    });
    const restartDefaultDevice = sinon.spy(track, '_restartDefaultDevice');
    track._onDeviceChange();
    await gUMCalled.promise;
    const promise = track.restart({ deviceId: 'usb-mic' });
    gUMPending.resolve();
    await Promise.all([promise, restartDefaultDevice.returnValues[0]]);
    assert.deepStrictEqual(track._constraints, { deviceId: 'usb-mic' });
    assert.strictEqual(track.isStopped, false);
  });

  it('keeps the application\'s constraints when it restarts and then stops the track during the restart', async () => {
    const gUMCalled = defer();
    const gUMPending = defer();
    let gUMCalls = 0;
    track = createLocalAudioTrack({
      enumerateDevices: () => Promise.resolve(newDefaultDevices),
      getUserMedia: constraints => {
        if (++gUMCalls > 1) {
          return fakeGetUserMedia(constraints);
        }
        gUMCalled.resolve();
        return gUMPending.promise.then(() => fakeGetUserMedia(constraints));
      },
      isCreatedByCreateLocalTracks: true
    });
    const restartDefaultDevice = sinon.spy(track, '_restartDefaultDevice');
    track._onDeviceChange();
    await gUMCalled.promise;
    await track.restart({ deviceId: 'usb-mic' });
    track.stop();
    gUMPending.resolve();
    await restartDefaultDevice.returnValues[0];
    assert.deepStrictEqual(track._constraints, { deviceId: 'usb-mic' });
    assert.strictEqual(track.isStopped, true);
  });

  it('keeps the application\'s constraints when it restarts with the new default device and then stops the track during the restart', async () => {
    const gUMCalled = defer();
    const gUMPending = defer();
    let gUMCalls = 0;
    track = createLocalAudioTrack({
      enumerateDevices: () => Promise.resolve(newDefaultDevices),
      getUserMedia: constraints => {
        if (++gUMCalls > 1) {
          return fakeGetUserMedia(constraints);
        }
        gUMCalled.resolve();
        return gUMPending.promise.then(() => fakeGetUserMedia(constraints));
      },
      isCreatedByCreateLocalTracks: true
    });
    const restartDefaultDevice = sinon.spy(track, '_restartDefaultDevice');
    track._onDeviceChange();
    await gUMCalled.promise;
    await track.restart({ deviceId: 'new-mic' });
    track.stop();
    gUMPending.resolve();
    await restartDefaultDevice.returnValues[0];
    assert.deepStrictEqual(track._constraints, { deviceId: 'new-mic' });
    assert.strictEqual(track.isStopped, true);
  });

  it('restores the original constraints when the application stops the track while replaceTrack is pending', async () => {
    track = createLocalAudioTrack({
      enumerateDevices: () => Promise.resolve(newDefaultDevices),
      isCreatedByCreateLocalTracks: true
    });
    const originalConstraints = Object.assign({}, track._constraints);
    const restartDefaultDevice = sinon.spy(track, '_restartDefaultDevice');
    const { _trackSender: trackSender } = track;
    const { setMediaStreamTrack } = trackSender;
    trackSender.setMediaStreamTrack = mediaStreamTrack => {
      track.stop();
      return setMediaStreamTrack.call(trackSender, mediaStreamTrack);
    };
    track._onDeviceChange();
    // NOTE: Let the resolved enumerateDevices() call _restartDefaultDevice().
    await new Promise(resolve => setImmediate(resolve));
    sinon.assert.calledOnce(restartDefaultDevice);
    await restartDefaultDevice.returnValues[0];
    assert.deepStrictEqual(track._constraints, originalConstraints);
    assert.strictEqual(deviceChangeListeners.size, 0);
    assert.strictEqual(track.isStopped, true);
  });

  it('does not restart when the application stops and restarts the track while enumerateDevices() is pending', async () => {
    const enumerateDevicesPending = defer();
    track = createLocalAudioTrack({
      enumerateDevices: () => enumerateDevicesPending.promise,
      isCreatedByCreateLocalTracks: true
    });
    const restartDefaultDevice = sinon.spy(track, '_restartDefaultDevice');
    track._onDeviceChange();
    track.stop();
    await track.restart({ deviceId: 'usb-mic' });
    enumerateDevicesPending.resolve(newDefaultDevices);
    // NOTE: The LocalAudioTrack's enumerateDevices() callback runs before this one.
    await enumerateDevicesPending.promise;
    sinon.assert.notCalled(restartDefaultDevice);
    assert.deepStrictEqual(track._constraints, { deviceId: 'usb-mic' });
  });

  it('does not restart when the application stops the track while enumerateDevices() is pending', async () => {
    const enumerateDevicesPending = defer();
    const getUserMedia = sinon.spy(fakeGetUserMedia);
    track = createLocalAudioTrack({
      enumerateDevices: () => enumerateDevicesPending.promise,
      getUserMedia,
      isCreatedByCreateLocalTracks: true
    });
    const restartDefaultDevice = sinon.spy(track, '_restartDefaultDevice');
    track._onDeviceChange();
    track.stop();
    enumerateDevicesPending.resolve(newDefaultDevices);
    // NOTE: The LocalAudioTrack's enumerateDevices() callback runs before this one.
    await enumerateDevicesPending.promise;
    sinon.assert.notCalled(restartDefaultDevice);
    sinon.assert.notCalled(getUserMedia);
    assert.strictEqual(track.isStopped, true);
  });
});

function createLocalAudioTrack(options, LocalAudioTrackClass = LocalAudioTrack) {
  const mediaStreamTrack = new MediaStreamTrack('audio');

  options = Object.assign({
    log,
    getUserMedia: fakeGetUserMedia,
    gUMSilentTrackWorkaround: (_log, gum, constraints) => gum(constraints)
  }, options);

  return new LocalAudioTrackClass(mediaStreamTrack, options);
}

describe('LocalAudioTrack with noise cancellation on iOS Chrome', () => {
  const LIB = '../../../../../lib';
  let detectSilentAudioCalls;
  let IOSChromeLocalAudioTrack;

  before(() => {
    global.document = global.document || new Document();
    [`${LIB}/media/track/localmediatrack`, `${LIB}/media/track/localaudiotrack`].forEach(m => delete require.cache[require.resolve(m)]);
    mock(`${LIB}/webrtc/util`, Object.assign({}, require(`${LIB}/webrtc/util`), { isIOSChrome: () => true }));
    mock(`${LIB}/util/detectsilentaudio`, () => {
      const deferred = defer();
      detectSilentAudioCalls.push(deferred);
      return deferred.promise;
    });
    IOSChromeLocalAudioTrack = require(`${LIB}/media/track/localaudiotrack`);
  });

  after(() => {
    mock.stopAll();
    [`${LIB}/media/track/localmediatrack`, `${LIB}/media/track/localaudiotrack`].forEach(m => delete require.cache[require.resolve(m)]);
    if (global.document instanceof Document) {
      delete global.document;
    }
  });

  beforeEach(() => {
    detectSilentAudioCalls = [];
  });

  function waitForDetectSilentAudioCalls(count) {
    return new Promise(resolve => {
      const check = () => (detectSilentAudioCalls.length >= count ? resolve() : setImmediate(check));
      check();
    });
  }

  it('does not fall back to the source MediaStreamTrack when the track is restarted again during the silence check', async () => {
    const noiseCancellation = {
      disablePermanently: sinon.spy(() => Promise.resolve()),
      sourceTrack: new MediaStreamTrack('audio'),
      reacquireTrack(reacquire) {
        return reacquire().then(sourceTrack => {
          this.sourceTrack = sourceTrack;
          return new MediaStreamTrack('audio');
        });
      },
      stop() {
        this.sourceTrack.stop();
      }
    };
    const track = createLocalAudioTrack({
      defaultDeviceCaptureMode: 'manual',
      isCreatedByCreateLocalTracks: true,
      noiseCancellation
    }, IOSChromeLocalAudioTrack);
    const promise = track.restart();
    await waitForDetectSilentAudioCalls(1);
    const promise2 = track.restart();
    await waitForDetectSilentAudioCalls(2);
    detectSilentAudioCalls[1].resolve(false);
    await promise2;
    // NOTE: The earlier restart's Krisp audio was stopped by the later restart, so it is silent.
    detectSilentAudioCalls[0].resolve(true);
    await promise;
    sinon.assert.notCalled(noiseCancellation.disablePermanently);
    assert.notStrictEqual(track.mediaStreamTrack, noiseCancellation.sourceTrack);
    assert.strictEqual(track.mediaStreamTrack.readyState, 'live');
    assert.strictEqual(track.isStopped, false);
  });
});
