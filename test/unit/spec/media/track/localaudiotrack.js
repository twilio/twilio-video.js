'use strict';

const assert = require('assert');
const sinon = require('sinon');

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
      assert.strictEqual(track._isEndedUnexpectedly, false);
      sinon.assert.notCalled(changed);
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

function createLocalAudioTrack(options) {
  const mediaStreamTrack = new MediaStreamTrack('audio');

  options = Object.assign({
    log,
    getUserMedia: fakeGetUserMedia,
    gUMSilentTrackWorkaround: (_log, gum, constraints) => gum(constraints)
  }, options);

  return new LocalAudioTrack(mediaStreamTrack, options);
}
