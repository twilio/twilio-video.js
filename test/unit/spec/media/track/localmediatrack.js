'use strict';

const assert = require('assert');
const sinon = require('sinon');

const LocalAudioTrack = require('../../../../../lib/media/track/localaudiotrack');
const LocalVideoTrack = require('../../../../../lib/media/track/localvideotrack');
const documentVisibilityMonitor = require('../../../../../lib/util/documentvisibilitymonitor');

const Document = require('../../../../lib/document');
const log = require('../../../../lib/fakelog');
const { fakeGetUserMedia, FakeMediaStreamTrack: MediaStreamTrack } = require('../../../../lib/fakemediastream');
const { combinationContext, waitForEvent, waitForSometime } = require('../../../../lib/util');
const { defer } = require('../../../../../lib/util');

[
  ['LocalAudioTrack', LocalAudioTrack],
  ['LocalVideoTrack', LocalVideoTrack]
].forEach(([description, LocalMediaTrack]) => {
  const kind = {
    LocalAudioTrack: 'audio',
    LocalVideoTrack: 'video'
  };

  describe(description, () => {
    before(() => {
      global.document = global.document || new Document();
    });

    after(() => {
      if (global.document instanceof Document) {
        delete global.document;
      }
    });

    let track;

    describe('constructor', () => {
      let mediaStreamTrack;

      before(() => {
        mediaStreamTrack = new MediaStreamTrack(kind[description]);
      });

      context('when called without the "options" argument', () => {
        it(`should return an instance of ${description}`, () => {
          assert(new LocalMediaTrack(mediaStreamTrack) instanceof LocalMediaTrack);
        });
      });
    });

    describe('.isEnabled', () => {
      it('should set the .isEnabled to the MediaStreamTrack\'s .enabled property', () => {
        track = createLocalMediaTrack(LocalMediaTrack, kind[description]);
        assert.equal(track.isEnabled, track.mediaStreamTrack.enabled);
        track.mediaStreamTrack.enabled = !track.mediaStreamTrack.enabled;
        assert.equal(track.isEnabled, track.mediaStreamTrack.enabled);
      });
    });

    describe('.isMuted', () => {
      it('should set the .isMuted to the MediaStreamTrack\'s .muted property', () => {
        track = createLocalMediaTrack(LocalMediaTrack, kind[description]);
        assert.equal(track.isMuted, track.mediaStreamTrack.muted);
        track.mediaStreamTrack.setMuted(!track.mediaStreamTrack.muted);
        assert.equal(track.isMuted, track.mediaStreamTrack.muted);
      });
    });

    describe('.isStopped', () => {
      it('should set .isStopped based on the state of the MediaStreamTrack\'s .readyState property', () => {
        track = createLocalMediaTrack(LocalMediaTrack, kind[description]);
        track.mediaStreamTrack.readyState = 'ended';
        assert(track.isStopped);
        track.mediaStreamTrack.readyState = 'live';
        assert(!track.isStopped);
      });
    });

    describe('.name', () => {
      context('when .name is not a string', () => {
        it('should set .name to the stringified version of the property', () => {
          const notAString = { foo: 'bar' };
          track = createLocalMediaTrack(LocalMediaTrack, kind[description], { name: notAString });
          assert.equal(track.name, String(notAString));
        });
      });

      [true, false].forEach(isNamePresentInOptions => {
        context(`when .name is ${isNamePresentInOptions ? '' : 'not '}present in LocalTrackOptions`, () => {
          it(`should set .name to ${isNamePresentInOptions ? 'LocalTrackOptions\' .name' : 'MediaStreamTrack\'s ID'}`, () => {
            track = isNamePresentInOptions
              ? createLocalMediaTrack(LocalMediaTrack, kind[description], { name: 'foo' })
              : createLocalMediaTrack(LocalMediaTrack, kind[description]);
            assert.equal(track.name, isNamePresentInOptions ? 'foo' : track.id);
          });
        });
      });
    });

    ['muted', 'unmuted'].forEach(event => {
      describe(`"${event}" event`, () => {
        context(`when the MediaStreamTrack emits on${event.replace(/d$/, '')} event`, () => {
          it(`should emit ${description}#${event}, passing the instance of ${description}`, async () => {
            track = createLocalMediaTrack(LocalMediaTrack, kind[description]);
            track.mediaStreamTrack.setMuted(event === 'unmuted');
            const eventEmitted = waitForEvent(track, event);
            track.mediaStreamTrack.setMuted(event === 'muted');
            const _track = await eventEmitted;
            assert.equal(track, _track);
          });
        });
      });
    });

    describe('"stopped" event', () => {
      context('when the MediaStreamTrack emits onended event', () => {
        it(`should emit ${description}#stopped, passing the instance of ${description}`, async () => {
          track = createLocalMediaTrack(LocalMediaTrack, kind[description]);
          const stoppedEvent = waitForEvent(track, 'stopped');
          assert(track.mediaStreamTrack.readyState !== 'ended');
          track.mediaStreamTrack.stop();
          const _track = await stoppedEvent;
          assert.equal(track, _track);
        });
      });
    });

    describe('._isEndedUnexpectedly', () => {
      let changed;

      function createTrack(options) {
        track = createLocalMediaTrack(LocalMediaTrack, kind[description], options);
        changed = sinon.spy();
        track.on('endedUnexpectedlyChanged', changed);
        return track;
      }

      it('is initially false', () => {
        assert.strictEqual(createTrack()._isEndedUnexpectedly, false);
      });

      it('becomes true when the MediaStreamTrack ends without being stopped by the SDK', () => {
        createTrack().mediaStreamTrack.stop();
        assert.strictEqual(track._isEndedUnexpectedly, true);
        sinon.assert.calledOnce(changed);
      });

      it('stays false when the application stops the track', () => {
        createTrack().stop();
        assert.strictEqual(track._isEndedUnexpectedly, false);
        sinon.assert.notCalled(changed);
      });

      it('becomes false when the application stops the track after the MediaStreamTrack ended', () => {
        createTrack().mediaStreamTrack.stop();
        track.stop();
        assert.strictEqual(track._isEndedUnexpectedly, false);
        sinon.assert.calledTwice(changed);
      });

      it('becomes false when the track is restarted after the MediaStreamTrack ended', async () => {
        createTrack({ isCreatedByCreateLocalTracks: true }).mediaStreamTrack.stop();
        const promise = track.restart();
        assert.strictEqual(track._isEndedUnexpectedly, true);
        await promise;
        assert.strictEqual(track._isEndedUnexpectedly, false);
        sinon.assert.calledTwice(changed);
      });

      it('stays true when restarting the track after the MediaStreamTrack ended fails', async () => {
        createTrack({
          getUserMedia: () => Promise.reject(new Error('foo')),
          isCreatedByCreateLocalTracks: true
        }).mediaStreamTrack.stop();
        await track.restart().catch(() => {});
        assert.strictEqual(track._isEndedUnexpectedly, true);
        sinon.assert.calledOnce(changed);
      });

      it('becomes true when restarting a live track fails', async () => {
        await createTrack({
          getUserMedia: () => Promise.reject(new Error('foo')),
          isCreatedByCreateLocalTracks: true
        }).restart().catch(() => {});
        assert.strictEqual(track._isEndedUnexpectedly, true);
        sinon.assert.calledOnce(changed);
      });

      it('stays false when restarting fails after the application stopped the track', async () => {
        let rejectGetUserMedia;
        createTrack({
          getUserMedia: () => new Promise((resolve, reject) => { rejectGetUserMedia = reject; }),
          isCreatedByCreateLocalTracks: true
        });
        const promise = track.restart().catch(() => {});
        track.stop();
        rejectGetUserMedia(new Error('foo'));
        await promise;
        assert.strictEqual(track._isEndedUnexpectedly, false);
        sinon.assert.notCalled(changed);
      });

      it('stays false when restarting fails after a later restart succeeded', async () => {
        const rejects = [];
        let getUserMediaCalls = 0;
        createTrack({
          getUserMedia: constraints => ++getUserMediaCalls === 1
            ? new Promise((resolve, reject) => rejects.push(reject))
            : fakeGetUserMedia(constraints),
          isCreatedByCreateLocalTracks: true
        });
        const promise = track.restart().catch(() => {});
        await track.restart();
        rejects[0](new Error('foo'));
        await promise;
        assert.strictEqual(track.isStopped, false);
        assert.strictEqual(track._isEndedUnexpectedly, false);
        sinon.assert.notCalled(changed);
      });

      it('becomes true, and "stopped" is emitted, when the new MediaStreamTrack ends before the restart listens for "ended"', async () => {
        createTrack({ isCreatedByCreateLocalTracks: true });
        const stopped = sinon.spy();
        track.on('stopped', stopped);
        const { _trackSender: trackSender } = track;
        const { setMediaStreamTrack } = trackSender;
        trackSender.setMediaStreamTrack = mediaStreamTrack => {
          mediaStreamTrack.stop();
          return setMediaStreamTrack.call(trackSender, mediaStreamTrack);
        };
        await track.restart();
        assert.strictEqual(track.isStopped, true);
        assert.strictEqual(track._isEndedUnexpectedly, true);
        sinon.assert.calledOnce(changed);
        // NOTE: The first "stopped" is for the MediaStreamTrack that the restart replaced.
        sinon.assert.calledTwice(stopped);
      });

      it('stays false when the application stops the track while the restart is pending', async () => {
        createTrack({ isCreatedByCreateLocalTracks: true });
        const { _trackSender: trackSender } = track;
        const { setMediaStreamTrack } = trackSender;
        trackSender.setMediaStreamTrack = mediaStreamTrack => {
          mediaStreamTrack.stop();
          track.stop();
          return setMediaStreamTrack.call(trackSender, mediaStreamTrack);
        };
        await track.restart();
        assert.strictEqual(track._isEndedUnexpectedly, false);
        sinon.assert.notCalled(changed);
      });

      it('stays false when a live track is restarted', async () => {
        await createTrack({ isCreatedByCreateLocalTracks: true }).restart();
        assert.strictEqual(track._isEndedUnexpectedly, false);
        sinon.assert.notCalled(changed);
      });
    });

    describe('#stop while restarting', () => {
      let getUserMediaCalls;
      let newMediaStreamTrack;

      // NOTE: Each getUserMedia call is pending until the test resolves it.
      function createTrack(options) {
        getUserMediaCalls = [];
        track = createLocalMediaTrack(LocalMediaTrack, kind[description], Object.assign({
          getUserMedia: constraints => new Promise((resolve, reject) => {
            const call = {
              constraints,
              reject,
              resolve: () => resolve(fakeGetUserMedia(constraints).then(stream => {
                call.track = stream.getTracks()[0];
                return stream;
              }))
            };
            getUserMediaCalls.push(call);
          }),
          isCreatedByCreateLocalTracks: true
        }, options));
        return track;
      }

      it('stops the re-acquired MediaStreamTrack instead of sending it when stopped while getUserMedia is pending', async () => {
        createTrack();
        const promise = track.restart();
        track.stop();
        getUserMediaCalls[0].resolve();
        await promise;
        assert.strictEqual(getUserMediaCalls[0].track.readyState, 'ended');
        assert.notStrictEqual(track.mediaStreamTrack, getUserMediaCalls[0].track);
        assert.strictEqual(track.isStopped, true);
      });

      it('stops the swapped-in MediaStreamTrack when stopped while replaceTrack is pending', async () => {
        track = createLocalMediaTrack(LocalMediaTrack, kind[description], { isCreatedByCreateLocalTracks: true });
        const stopped = sinon.spy();
        track.on('stopped', stopped);
        const { _trackSender: trackSender } = track;
        const { setMediaStreamTrack } = trackSender;
        trackSender.setMediaStreamTrack = mediaStreamTrack => {
          newMediaStreamTrack = mediaStreamTrack;
          track.stop();
          return setMediaStreamTrack.call(trackSender, mediaStreamTrack);
        };
        await track.restart();
        assert.strictEqual(track.mediaStreamTrack, newMediaStreamTrack);
        assert.strictEqual(newMediaStreamTrack.readyState, 'ended');
        assert.strictEqual(track.isStopped, true);
        // NOTE: The first "stopped" is for the MediaStreamTrack that the restart replaced.
        sinon.assert.calledTwice(stopped);
      });

      combinationContext([
        [[true, false], x => `${x ? 'after stopping ' : ''}while getUserMedia is pending`],
        [[true, false], x => `when the earlier getUserMedia resolves ${x ? 'first' : 'last'}`]
      ], ([stopInBetween, earlierFirst]) => {
        it('uses the latest restart\'s MediaStreamTrack and constraints', async () => {
          createTrack();
          const promise = track.restart({ deviceId: 'first' });
          if (stopInBetween) {
            track.stop();
          }
          const promise2 = track.restart({ deviceId: 'second' });
          (earlierFirst ? [0, 1] : [1, 0]).forEach(i => getUserMediaCalls[i].resolve());
          await Promise.all([promise, promise2]);
          assert.strictEqual(getUserMediaCalls[0].track.readyState, 'ended');
          assert.strictEqual(track.mediaStreamTrack, getUserMediaCalls[1].track);
          assert.strictEqual(track.isStopped, false);
          assert.deepStrictEqual(track._constraints, { deviceId: 'second' });
        });
      });

      it('stops the re-acquired MediaStreamTracks of restarts that the application stopped', async () => {
        createTrack();
        const promise = track.restart();
        const promise2 = track.restart();
        track.stop();
        getUserMediaCalls.forEach(call => call.resolve());
        await Promise.all([promise, promise2]);
        getUserMediaCalls.forEach(call => assert.strictEqual(call.track.readyState, 'ended'));
        assert.strictEqual(track.isStopped, true);
      });

      it('does not keep sending a swapped-in MediaStreamTrack when a later restart fails', async () => {
        createTrack();
        const { _trackSender: trackSender } = track;
        const { setMediaStreamTrack } = trackSender;
        let promise2;
        trackSender.setMediaStreamTrack = mediaStreamTrack => {
          trackSender.setMediaStreamTrack = setMediaStreamTrack;
          promise2 = track.restart().catch(() => {});
          return setMediaStreamTrack.call(trackSender, mediaStreamTrack);
        };
        const promise = track.restart();
        getUserMediaCalls[0].resolve();
        await promise;
        getUserMediaCalls[1].reject(new Error('foo'));
        await promise2;
        assert.strictEqual(getUserMediaCalls[0].track.readyState, 'ended');
        assert.strictEqual(track.isStopped, true);
        assert.strictEqual(track._isEndedUnexpectedly, true);
      });

      it('does not stop a later restart\'s MediaStreamTrack when the earlier restart finishes swapping in after it', async () => {
        createTrack();
        const { _setMediaStreamTrack: setMediaStreamTrack } = track;
        const swapPending = defer();
        let promise2;
        // NOTE: The earlier restart's swap finishes after the later restart (as with the silence
        // check in LocalAudioTrack#_setMediaStreamTrack on iOS Chrome).
        track._setMediaStreamTrack = function(mediaStreamTrack) {
          track._setMediaStreamTrack = setMediaStreamTrack;
          return setMediaStreamTrack.call(this, mediaStreamTrack).then(() => {
            promise2 = track.restart();
            getUserMediaCalls[1].resolve();
            return promise2.then(() => swapPending.promise);
          });
        };
        const promise = track.restart();
        getUserMediaCalls[0].resolve();
        await new Promise(resolve => setImmediate(resolve));
        swapPending.resolve();
        await Promise.all([promise, promise2]);
        assert.strictEqual(track.mediaStreamTrack, getUserMediaCalls[1].track);
        assert.strictEqual(track.mediaStreamTrack.readyState, 'live');
        assert.strictEqual(getUserMediaCalls[0].track.readyState, 'ended');
        assert.strictEqual(track.isStopped, false);
      });

      it('sets ._isEndedUnexpectedly once when a later restart fails before this restart finishes swapping in', async () => {
        createTrack();
        const changed = sinon.spy();
        track.on('endedUnexpectedlyChanged', changed);
        const { _trackSender: trackSender } = track;
        const { setMediaStreamTrack } = trackSender;
        let promise2;
        trackSender.setMediaStreamTrack = mediaStreamTrack => {
          trackSender.setMediaStreamTrack = setMediaStreamTrack;
          promise2 = track.restart().catch(() => {});
          return new Promise(resolve => setImmediate(resolve)).then(() => {
            getUserMediaCalls[1].reject(new Error('foo'));
            return promise2;
          }).then(() => setMediaStreamTrack.call(trackSender, mediaStreamTrack));
        };
        const promise = track.restart();
        getUserMediaCalls[0].resolve();
        await Promise.all([promise, promise2]);
        assert.strictEqual(getUserMediaCalls[0].track.readyState, 'ended');
        assert.strictEqual(track.isStopped, true);
        assert.strictEqual(track._isEndedUnexpectedly, true);
        sinon.assert.calledOnce(changed);
      });

      it('keeps ._isEndedUnexpectedly true when the new MediaStreamTrack ends while the swap is finishing', async () => {
        createTrack();
        const changed = sinon.spy();
        track.on('endedUnexpectedlyChanged', changed);
        const { _setMediaStreamTrack: setMediaStreamTrack } = track;
        // NOTE: As with the silence check in LocalAudioTrack#_setMediaStreamTrack on iOS Chrome, the
        // swap finishes after the SDK listens for "ended".
        track._setMediaStreamTrack = function(mediaStreamTrack) {
          return setMediaStreamTrack.call(this, mediaStreamTrack).then(() => mediaStreamTrack.stop());
        };
        const promise = track.restart();
        getUserMediaCalls[0].resolve();
        await promise;
        assert.strictEqual(track.isStopped, true);
        assert.strictEqual(track._isEndedUnexpectedly, true);
        sinon.assert.calledOnce(changed);
      });

      it('does not let the SDK restart the track after the application stopped it', async () => {
        const getUserMedia = sinon.spy(fakeGetUserMedia);
        track = createLocalMediaTrack(LocalMediaTrack, kind[description], { getUserMedia, isCreatedByCreateLocalTracks: true });
        track.stop();
        await track._restart();
        sinon.assert.notCalled(getUserMedia);
        assert.strictEqual(track.isStopped, true);
      });

      it('does not reinstall workaroundWebKitBug1208516 when stopped while getUserMedia is pending', async () => {
        document.visibilityState = 'visible';
        createTrack({ workaroundWebKitBug1208516: true });
        const promise = track.restart();
        track.stop();
        getUserMediaCalls[0].resolve();
        await promise;
        assert.strictEqual(track._workaroundWebKitBug1208516Cleanup, null);
      });

      it('installs workaroundWebKitBug1208516 once when restarted again while getUserMedia is pending', async () => {
        document.visibilityState = 'visible';
        createTrack({ workaroundWebKitBug1208516: true });
        const onVisibilityChange = sinon.spy(documentVisibilityMonitor, 'onVisibilityChange');
        try {
          const promise = track.restart();
          const promise2 = track.restart();
          getUserMediaCalls.forEach(call => call.resolve());
          await Promise.all([promise, promise2]);
          sinon.assert.calledOnce(onVisibilityChange);
        } finally {
          onVisibilityChange.restore();
          track.stop();
        }
      });
    });

    describe('#disable', () => {
      before(() => {
        track = createLocalMediaTrack(LocalMediaTrack, kind[description]);
        track.enable = sinon.spy();
        track.disable();
      });

      it('should call .enable with false', () => {
        sinon.assert.calledWith(track.enable, false);
      });
    });

    describe('#_setMediaStreamTrack', () => {
      let dummyElement;
      beforeEach(() => {
        dummyElement = { oncanplay: 'bar', remove: sinon.spy() };
        document.createElement = sinon.spy(() => {
          return dummyElement;
        });
        track = createLocalMediaTrack(LocalMediaTrack, kind[description]);
        track._attach = sinon.spy(el => el);
        track._detachElement = sinon.spy();
        track._attachments.delete = sinon.spy();
      });

      it('should not replace track id or name', async () => {
        const newTrack = new MediaStreamTrack(kind[description]);
        const trackId = track.id;
        const trackName = track.name;
        await track._setMediaStreamTrack(newTrack);
        assert.equal(track.id, trackId);
        assert.equal(track.name, trackName);
      });

      it('should update underlying mediaStreamTrack if unprocessedTrack does not exists', async () => {
        const stub = sinon.stub();
        const originalFn = track._trackSender.setMediaStreamTrack;
        track._trackSender.setMediaStreamTrack = mediaStreamTrack => {
          stub(mediaStreamTrack);
          return originalFn.call(track._trackSender, mediaStreamTrack);
        };
        const newTrack = new MediaStreamTrack(kind[description]);
        await track._setMediaStreamTrack(newTrack);
        assert.equal(track.mediaStreamTrack, newTrack);
        sinon.assert.calledWith(stub, newTrack);
      });

      it('should not update underlying mediaStreamTrack if unprocessedTrack exists', async () => {
        const stub = sinon.stub();
        const originalFn = track._trackSender.setMediaStreamTrack;
        track._trackSender.setMediaStreamTrack = mediaStreamTrack => {
          stub(mediaStreamTrack);
          return originalFn.call(track._trackSender, mediaStreamTrack);
        };
        const newTrack = new MediaStreamTrack(kind[description]);
        track._unprocessedTrack = new MediaStreamTrack(kind[description]);
        await track._setMediaStreamTrack(newTrack);
        assert.equal(newTrack, track._unprocessedTrack);
        sinon.assert.notCalled(stub);
      });

      it('should fire stopped and started events before and after replacing track respectively', async () => {
        const started1Promise = waitForEvent(track, 'started');
        dummyElement.oncanplay();
        await started1Promise;

        const newTrack = new MediaStreamTrack(kind[description]);
        const stopped1Promise = waitForEvent(track, 'stopped');
        const started2Promise = waitForEvent(track, 'started');

        await track._setMediaStreamTrack(newTrack);
        await stopped1Promise;
        dummyElement.oncanplay();
        await started2Promise;
      });

      it('should maintain enabled/disabled state of the track', async () => {
        const newTrack = new MediaStreamTrack(kind[description]);
        assert.equal(track.isEnabled, true);
        track.disable();
        assert.equal(track.isEnabled, false);
        await track._setMediaStreamTrack(newTrack);
        assert.equal(track.isEnabled, false);
      });

    });

    describe('#enable', () => {
      context('when called with the same boolean value as the underlying MediaStreamTrack\'s .enabled', () => {
        let trackDisabledEmitted;
        let trackEnabledEmitted;

        before(() => {
          track = createLocalMediaTrack(LocalMediaTrack, kind[description]);
          track.mediaStreamTrack.enabled = Math.random() > 0.5;
          track.on('disabled', () => { trackDisabledEmitted = true; });
          track.on('enabled', () => { trackEnabledEmitted = true; });
        });

        it('should not emit the "disabled" or "enabled" events', () => {
          track.enable(track.mediaStreamTrack.enabled);
          assert(!(trackDisabledEmitted || trackEnabledEmitted));
        });
      });

      [true, false].forEach(enabled => {
        context(`when .enable is called with ${enabled}`, () => {
          context(`and the underlying MediaStreamTrack's .enabled is ${!enabled}`, () => {
            let eventEmitted;

            before(() => {
              track =  createLocalMediaTrack(LocalMediaTrack, kind[description]);
              track.mediaStreamTrack.enabled = !enabled;
              track.on(enabled ? 'enabled' : 'disabled', () => { eventEmitted = true; });
              track.enable(enabled);
            });

            it(`should set the underlying MediaStreamTrack's .enabled to ${enabled}`, () => {
              assert.equal(track.mediaStreamTrack.enabled, enabled);
            });

            it(`should emit the ${enabled ? 'enabled' : 'disabled'} event`, () => {
              assert(eventEmitted);
            });
          });
        });
      });
    });

    describe('#restart', () => {
      combinationContext([
        [
          [true, false],
          x => `when called on a ${description} that was ${x ? '' : 'not '}created using either createLocalTracks or create${description}`
        ],
        [
          [undefined, { foo: 'bar' }],
          x => `when called with${x ? '' : 'out'} constraints`
        ],
        [
          [true, false],
          x => `when getUserMedia ${x ? 'resolves with a MediaStream' : 'rejects with an Error'}`
        ],
        [
          [true, false],
          x => `when the current MediaStreamTrack's .muted is ${x}`
        ],
        [
          [true, false],
          x => `when the new MediaStreamTrack's .muted is ${x}`
        ]
      ], ([isCreatedByCreateLocalTracks, constraints, gUMSucceeds, currentMuted, newMuted]) => {
        const restartArgs = constraints ? [constraints] : [];
        let error;
        let events;
        let getUserMedia;
        let mediaStream;
        let track;
        let stoppedEmitted = false;

        before(async () => {
          getUserMedia = sinon.spy(gUMSucceeds ? (...args) => fakeGetUserMedia(...args).then(stream => {
            stream.getTracks().forEach(track => track.setMuted(newMuted));
            mediaStream = stream;
            return stream;
          }) : () => Promise.reject(new Error('foo')));

          track = createLocalMediaTrack(LocalMediaTrack, kind[description], {
            getUserMedia,
            isCreatedByCreateLocalTracks
          }, {
            baz: 'zee'
          });

          track.mediaStreamTrack.setMuted(currentMuted);

          const setMediaStreamTrack = track._setMediaStreamTrack;
          track._setMediaStreamTrack = sinon.spy((...args) => setMediaStreamTrack.apply(track, args));

          track.once('stopped', () => {
            stoppedEmitted = true;
          });

          events = [];
          ['muted', 'unmuted'].forEach(event => track.once(event, () => events.push(event)));

          try {
            await track.restart(...restartArgs);
          } catch (err) {
            error = err;
          }
        });

        if (!(isCreatedByCreateLocalTracks && gUMSucceeds)) {
          if (!isCreatedByCreateLocalTracks) {
            it('should not call getUserMedia', () => {
              sinon.assert.notCalled(getUserMedia);
            });
          } else {
            it('should stop the track', () => {
              assert(stoppedEmitted, 'stop was emitted');
            });

            it(`should call getUserMedia with the ${restartArgs.length > 0 ? 'new' : 'existing'} constraints`, () => {
              sinon.assert.calledWith(getUserMedia, Object.assign({
                audio: false,
                video: false
              }, {
                [kind[description]]: restartArgs.length > 0
                  ? { foo: 'bar' }
                  : { baz: 'zee' }
              }));
            });

            it('should neither emit "muted" nor "unmuted" events', () => {
              assert.deepStrictEqual(events, []);
            });
          }

          it(`should reject with ${!isCreatedByCreateLocalTracks ? 'a TypeError' : 'the Error raised by getUserMedia'}`, () => {
            if (!isCreatedByCreateLocalTracks) {
              assert(error instanceof TypeError);
            } else {
              assert(error.message, 'foo');
            }
          });

          it('should not call _setMediaStreamTrack', () => {
            sinon.assert.notCalled(track._setMediaStreamTrack);
          });

          it('should neither emit "muted" nor "unmuted" events', () => {
            assert.deepStrictEqual(events, []);
          });
        } else {
          it('should not reject', () => {
            assert.equal(typeof error, 'undefined');
          });

          it(`should call getUserMedia with the ${restartArgs.length > 0 ? 'new' : 'existing'} constraints`, () => {
            sinon.assert.calledWith(getUserMedia, Object.assign({
              audio: false,
              video: false
            }, {
              [kind[description]]: restartArgs.length > 0
                ? { foo: 'bar' }
                : { baz: 'zee' }
            }));
          });

          it('should call _setMediaStreamTrack with the MediaStreamTrack returned by getUserMedia', () => {
            sinon.assert.calledWith(track._setMediaStreamTrack, mediaStream.getTracks()[0]);
          });

          if (currentMuted === newMuted) {
            it('should neither emit "muted" nor "unmuted" events', () => {
              assert.deepStrictEqual(events, []);
            });
          } else {
            const expectedEvent = newMuted ? 'muted' : 'unmuted';
            it(`should emit "${expectedEvent}"`, () => {
              assert.deepStrictEqual(events, [expectedEvent]);
            });
          }
        }
      });
    });

    describe('#stop', () => {
      const dummyElement = {
        oncanplay: null,
        videoWidth: 320,
        videoHeight: 240,
        remove: sinon.spy()
      };

      before(() => {
        track = createLocalMediaTrack(LocalMediaTrack, kind[description]);
        track._createElement = sinon.spy(() => dummyElement);
      });

      it('should not change the value of isEnabled', done => {
        const startedTimeout = setTimeout(
          done.bind(null, new Error('track#started didn\'t fire')),
          1000
        );
        track.on('started', () => {
          const isEnabled = track.isEnabled;
          clearTimeout(startedTimeout);
          track.stop();
          assert.equal(isEnabled, track.isEnabled);
          done();
        });
        track.emit('started', track);
      });
    });

    describe('Object.keys', () => {
      let track;

      before(() => {
        track = createLocalMediaTrack(LocalMediaTrack, kind[description]);
      });

      it('only returns public properties', () => {
        if (kind[description] === 'audio') {
          assert.deepEqual(Object.keys(track), [
            'kind',
            'name',
            'isStarted',
            'mediaStreamTrack',
            'processedTrack',
            'id',
            'isEnabled',
            'isMuted',
            'isStopped',
            'noiseCancellation'
          ]);
        } else {
          assert.deepEqual(Object.keys(track), [
            'kind',
            'name',
            'isStarted',
            'mediaStreamTrack',
            'processedTrack',
            'dimensions',
            'processor',
            'id',
            'isEnabled',
            'isMuted',
            'isStopped'
          ]);
        }
      });
    });

    describe('#toJSON', () => {
      let track;

      before(() => {
        track = createLocalMediaTrack(LocalMediaTrack, kind[description]);
      });

      it('only returns public properties', () => {
        if (kind[description] === 'audio') {
          assert.deepEqual(track.toJSON(), {
            id: track.id,
            isEnabled: track.isEnabled,
            isMuted: track.isMuted,
            isStarted: track.isStarted,
            isStopped: track.isStopped,
            kind: track.kind,
            mediaStreamTrack: track.mediaStreamTrack,
            name: track.name,
            processedTrack: null,
            noiseCancellation: null,
          });
        } else {
          assert.deepEqual(track.toJSON(), {
            id: track.id,
            isEnabled: track.isEnabled,
            isMuted: track.isMuted,
            isStarted: track.isStarted,
            isStopped: track.isStopped,
            dimensions: track.dimensions,
            kind: track.kind,
            mediaStreamTrack: track.mediaStreamTrack,
            name: track.name,
            processor: null,
            processedTrack: null
          });
        }
      });
    });
  });

  describe(`workaroundWebKitBug1208516 for ${description}`, () => {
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
      if (global.document instanceof Document && description === 'LocalVideoTrack') {
        delete global.document;
      }
    });

    describe('constructor', () => {
      context('when called without workaroundWebKitBug1208516', () => {
        let track;

        before(() => {
          document.visibilityState = 'visible';
          track = createLocalMediaTrack(LocalMediaTrack, kind[description], {}, {}, [
            'addEventListener',
            'removeEventListener'
          ]);
        });

        it('does not register for document visibility change', () => {
          sinon.assert.notCalled(document.addEventListener);
        });

        it('should not listen to "ended" and "unmute" events on the underlying MediaStreamTrack', () => {
          const events = track.mediaStreamTrack.addEventListener.args.map(([event]) => event);
          assert.deepStrictEqual(events, ['mute', 'unmute', 'ended']);
        });
      });

      context('when called with workaroundWebKitBug1208516', () => {
        let localMediaTrack = null;
        let gumRejections = 0;
        before(() => {
          document.visibilityState = 'visible';
          localMediaTrack = createLocalMediaTrack(LocalMediaTrack, kind[description], {
            workaroundWebKitBug1208516: true,
          }, {}, [
            'addEventListener',
            'removeEventListener'
          ],
          () => gumRejections-- > 0);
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

        it('should listen to "ended" and "unmute" events on the underlying MediaStreamTrack', () => {
          const events = localMediaTrack.mediaStreamTrack.addEventListener.args.map(([event]) => event);
          assert.deepStrictEqual(events, ['mute', 'unmute', 'ended', 'ended', 'mute', 'unmute']);
        });

        it('should not cause unhandled rejections from failure in GUM', async () => {
          let unhandledRejections = 0;
          const unhandledRejectionHandler = () => unhandledRejections++;
          process.on('unhandledRejection', unhandledRejectionHandler);

          document.visibilityState = 'visible';
          localMediaTrack.mediaStreamTrack.readyState = 'ended';
          gumRejections = 1; // let gum reject for next call.
          document.emit('visibilitychange', document.visibilityState);

          await waitForSometime(100);
          process.off('unhandledRejection', unhandledRejectionHandler);
          assert.equal(unhandledRejections, 0, `unhandled rejections: ${unhandledRejections}`);
        });

        it('should call setMediaStreamTrack on all senders when document is visible and MediaStreamTrack has ended', async () => {
          document.visibilityState = 'visible';
          localMediaTrack.mediaStreamTrack.readyState = 'ended';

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
          senders.forEach(sender => localMediaTrack._trackSender.addSender(sender));
          assert.equal(replaceTrackPromises.length, senders.length);

          document.emit('visibilitychange', document.visibilityState);
          await Promise.all(replaceTrackPromises);
        });

        it('should call setMediaStreamTrack on all senders when MediaStreamTrack has ended', () => {
          document.visibilityState = 'visible';
          localMediaTrack.mediaStreamTrack.readyState = 'ended';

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
          senders.forEach(sender => localMediaTrack._trackSender.addSender(sender));
          assert.equal(replaceTrackPromises.length, senders.length);

          // Emit "ended" event on the MediaStreamTrack
          localMediaTrack.mediaStreamTrack.stop();

          return Promise.all(replaceTrackPromises);
        });

        it('should wait until MediaStreamTrack is re-acquired before calling the visible phase 2 callback even if MediaStreamTrack ends first', async () => {
          const mediaStreamTrack = localMediaTrack.mediaStreamTrack;
          document.visibilityState = 'visible';
          mediaStreamTrack.readyState = 'ended';

          // create two fake RTCRtpSender
          const senders = [1, 2].map(() => {
            const deferred = defer();
            return {
              track: 'foo', // track is replaced only when sender.track is not falsy.
              resolveReplaceTrack: () => deferred.resolve(),
              replaceTrack: () => deferred.promise
            };
          });

          // setup senders
          senders.forEach(sender => localMediaTrack._trackSender.addSender(sender));

          // Emit "ended" event on the MediaStreamTrack
          localMediaTrack.mediaStreamTrack.stop();

          // When document visible phase 2 callback is called, test whether MediaStreamTrack is re-acquired
          const phase2Promise = new Promise(resolve => documentVisibilityMonitor.onVisibilityChange(2, function onVisible() {
            documentVisibilityMonitor.offVisibilityChange(2, onVisible);
            assert.notEqual(mediaStreamTrack, localMediaTrack.mediaStreamTrack);
            resolve();
          }));

          // Wait for some time and then emit document visibility
          await waitForSometime(50);
          document.emit('visibilitychange', document.visibilityState);

          // Wait for some time and resolve the Promise returned by each RTCRtpSender.replaceTrack
          await waitForSometime(100);
          senders.forEach(sender => sender.resolveReplaceTrack());

          return phase2Promise;
        });

        it('un-registers for document visibility change and "ended" and "unmute" events when track is stopped', () => {
          sinon.assert.callCount(document.addEventListener, 1);
          sinon.assert.calledWith(document.addEventListener, 'visibilitychange');
          sinon.assert.callCount(document.removeEventListener, 0);

          localMediaTrack.stop();
          sinon.assert.callCount(document.removeEventListener, 1);
          sinon.assert.calledWith(document.removeEventListener, 'visibilitychange');

          ['ended', 'unmute'].forEach(event => {
            sinon.assert.calledWith(localMediaTrack.mediaStreamTrack.removeEventListener, event);
          });
        });
      });
    });
  });
});

function createLocalMediaTrack(LocalMediaTrack, kind, options = {}, constraints = {}, stubMediaStreamTrackMethods = [], shouldGUMReject) {
  const mediaStreamTrack = new MediaStreamTrack(kind);
  stubMethods(mediaStreamTrack, stubMediaStreamTrackMethods);

  options = Object.assign({
    [kind]: constraints,
    log,
    getUserMedia: constraints => fakeGetUserMedia(constraints).then(stream => {
      stream.getTracks().forEach(track => stubMethods(track, stubMediaStreamTrackMethods));
      return stream;
    }),
    gUMSilentTrackWorkaround: (_log, gum, constraints) => gum(constraints).then(stream => {
      if (shouldGUMReject && shouldGUMReject()) {
        throw new Error('GUM Rejected');
      }
      stream.getTracks().forEach(track => stubMethods(track, stubMediaStreamTrackMethods));
      return stream;
    })
  }, options);

  return new LocalMediaTrack(mediaStreamTrack, options);
}

function stubMethods(instance, methods) {
  methods.forEach(method => {
    const fn = instance[method];
    instance[method] = sinon.spy((...args) => fn.apply(instance, args));
  });
}
