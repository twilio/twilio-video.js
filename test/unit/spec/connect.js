'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const sinon = require('sinon');
const { inherits } = require('util');

const { a } = require('../../lib/util');
const { defer } = require('../../../lib/util');
const connect = require('../../../lib/connect');

const {
  DEFAULT_LOGGER_NAME,
  DEFAULT_LOG_LEVEL,
  WS_SERVER,
  DEFAULT_REGION,
  subscriptionMode,
  clientTrackSwitchOffControl,
  trackSwitchOffMode,
  trackPriority,
  videoContentPreferencesMode,
} = require('../../../lib/util/constants');

const Log = require('../../../lib/util/log');
const Signaling = require('../../../lib/signaling');
const RoomSignaling = require('../../../lib/signaling/room');
const ConnectionSlowAlert = require('../../../lib/qualityalerts/connectionslowalert');
const QualityAlertManager = require('../../../lib/qualityalerts/qualityalertmanager');
const telemetry = require('../../../lib/insights/telemetry');

const { FakeMediaStreamTrack, fakeGetUserMedia } = require('../../lib/fakemediastream');

const token = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiIsImN0eSI6InR3aWxpby1mcGE7dj0xIn0.eyJqdGkiOiJTSzY3NGIxODg2OWYxMWZhY2M2NjVhNjVmZDRkZGYyZjRmLTE0NzUxOTAzNDgiLCJncmFudHMiOnsiaWRlbnRpdHkiOiJhc2QiLCJydGMiOnsiY29uZmlndXJhdGlvbl9wcm9maWxlX3NpZCI6IlZTM2Y3NWUwZjE0ZTdjOGIyMDkzOGZjNTA5MmU4MmYyM2EifX0sImlhdCI6MTQ3NTE5MDM0OCwiZXhwIjoxNDc1MTkzOTQ4LCJpc3MiOiJTSzY3NGIxODg2OWYxMWZhY2M2NjVhNjVmZDRkZGYyZjRmIiwic3ViIjoiQUM5NmNjYzkwNDc1M2IzMzY0ZjI0MjExZThkOTc0NmE5MyJ9.N0UuZSblqb7MknNuiRkiEVVEdmztm5AdYIhQp7zU2PI';

describe('connect', () => {
  describe('called with options that is not an object', () => {
    it('should return a rejected CancelablePromise', async () => {
      const invalidOptions = [1, 'foo', false, ['bar']];
      const failedConnectAttempts = invalidOptions.map(options => connect(token, options).then(() => {
        throw new Error('Unexpected resolution');
      }, error => error));
      const connectErrors = await Promise.all(failedConnectAttempts);
      assert.equal(connectErrors.length, invalidOptions.length);
      connectErrors.forEach(error => assert(error instanceof TypeError));
    });
  });

  describe('called with options with one or more keys explicitly set to undefined', () => {
    // eslint-disable-next-line require-await
    it('should set those keys to their default values', async () => {
      const mockSignaling = new Signaling();
      mockSignaling.connect = () => Promise.resolve(() => new RoomSignaling());
      const signaling = sinon.spy(() => mockSignaling);

      connect(token, {
        iceServers: [],
        loggerName: undefined,
        logLevel: undefined,
        signaling,
        wsServer: undefined
      });

      const options = signaling.args[0][1];
      assert.equal(options.loggerName, DEFAULT_LOGGER_NAME);
      assert.equal(options.logLevel, DEFAULT_LOG_LEVEL);
      assert.equal(options.region, DEFAULT_REGION);
      /* eslint new-cap:0 */
      assert.equal(options.wsServer, WS_SERVER(options.environment, options.region));
    });
  });

  [
    {
      name: 'logLevel',
      newName: 'Video.Logger',
      value: 'debug',
      shouldDelete: false,
    },
    {
      name: 'abortOnIceServersTimeout',
      value: true,
      shouldDelete: true,
    },
    {
      name: 'dscpTagging',
      newName: 'enableDscp',
      value: true,
      shouldDelete: true
    },
    {
      name: 'eventListener',
      newName: 'Video.Logger',
      value: sinon.spy(),
      shouldDelete: false
    },
    {
      name: 'iceServersTimeout',
      value: 2000,
      shouldDelete: true
    },
  ].forEach(({ name, newName, value, shouldDelete }) => {
    describe(`called with the deprecated ConnectOptions "${name}"`, () => {
      let signaling;

      before(() => {
        const mockSignaling = new Signaling();
        mockSignaling.connect = () => Promise.resolve(() => new RoomSignaling());
        signaling = sinon.spy(() => mockSignaling);
      });

      ['first', 'second'].forEach(callCount => {
        context(`for the ${callCount} time`, () => {
          before(() => {
            connect(token, {
              [name]: value,
              iceServers: [],
              signaling,
              Log: function() {
                return sinon.createStubInstance(Log);
              }
            });
          });

          if (shouldDelete) {
            it(`should remove "${name}" from ConnectOptions`, () => {
              const options = signaling.args[0][1];
              assert(!(name in options));
            });
          } else {
            it(`should not remove "${name}" from ConnectOptions`, () => {
              const options = signaling.args[0][1];
              assert(name in options);
            });
          }

          if (newName && shouldDelete) {
            it(`should set ConnectOptions#${newName} to ConnectOptions#${name}`, () => {
              const options = signaling.args[0][1];
              assert.equal(options[newName], value);
            });
          }

          if (newName && !shouldDelete) {
            it(`should not set ConnectOptions#${newName} to ConnectOptions#${name}`, () => {
              const options = signaling.args[0][1];
              assert(!options[newName]);
            });
          }

          if (callCount === 'first') {
            it('should call .warn on the underlying Log with the deprecation warning message', () => {
              const options = signaling.args[0][1];
              const warning = newName
                ? `The ConnectOptions "${name}" is deprecated and scheduled for removal. Please use "${newName}" instead.`
                : `The ConnectOptions "${name}" is no longer applicable and will be ignored.`;
              sinon.assert.calledWith(options.log.warn, warning);
            });
          } else {
            it('should not call .warn on the underlying Log', () => {
              const options = signaling.args[1][1];
              sinon.assert.notCalled(options.log.warn);
            });
          }
        });
      });
    });
  });

  describe('called with ConnectOptions#bandwidthProfile', () => {
    const subscriptionModes = Object.values(subscriptionMode);
    const trackPriorities = Object.values(trackPriority);
    const trackSwitchOffModes = Object.values(trackSwitchOffMode);
    const clientTrackSwitchOffControls = Object.values(clientTrackSwitchOffControl);
    const contentPreferencesModes = Object.values(videoContentPreferencesMode);

    let mockSignaling;
    let signaling;

    beforeEach(() => {
      mockSignaling = new Signaling();
      mockSignaling.connect = () => Promise.resolve(() => new RoomSignaling());
      signaling = sinon.spy(() => mockSignaling);
    });
    [
      [null, 'that is null', TypeError, 'object'],
      ['foo', 'that is not an object', TypeError, 'object'],
      [['bar'], 'that is an Array', TypeError, 'object'],
      [{ video: null }, 'whose .video is null', TypeError, 'object'],
      [{ video: 'baz' }, 'whose .video is not an object', TypeError, 'object'],
      [{ video: ['zee'] }, 'whose .video is an Array', TypeError, 'object'],
      [{ video: { dominantSpeakerPriority: 2 } }, `whose .video.dominantSpeakerPriority is not one of ${trackPriorities.join(', ')}`, RangeError, trackPriorities],
      [{ video: { maxSubscriptionBitrate: false } }, 'whose .video.maxSubscriptionBitrate is not a number', TypeError, 'number'],
      [{ video: { maxTracks: {} } }, 'whose .video.maxTracks is not a number', TypeError, 'number'],
      [{ video: { maxTracks: NaN } }, 'whose .video.maxTracks is NAN', TypeError, 'number'],
      [{ video: { mode: 'foo' } }, `whose .video.mode is not one of ${subscriptionModes.join(', ')}`, RangeError, subscriptionModes],
      [{ video: { trackSwitchOffMode: 'foo' } }, `whose .video.trackSwitchOffMode is not one of ${trackSwitchOffModes.join(', ')}`, RangeError, trackSwitchOffModes],
      [{ video: { renderDimensions: null } }, 'whose .video.renderDimensions is null', TypeError, 'object'],
      [{ video: { renderDimensions: true } }, 'whose .video.renderDimensions is not an object', TypeError, 'object'],
      [{ video: { renderDimensions: ['foo'] } }, 'whose .video.renderDimensions is an Array', TypeError, 'object'],
      [{ video: { renderDimensions: { high: null } } }, 'whose .video.renderDimensions.high is null', TypeError, 'object'],
      [{ video: { renderDimensions: { high: 2 } } }, 'whose .video.renderDimensions.high is not an object', TypeError, 'object'],
      [{ video: { renderDimensions: { high: ['bar'] } } }, 'whose .video.renderDimensions.high is an Array', TypeError, 'object'],
      [{ video: { renderDimensions: { low: null } } }, 'whose .video.renderDimensions.low is null', TypeError, 'object'],
      [{ video: { renderDimensions: { low: 2 } } }, 'whose .video.renderDimensions.low is not an object', TypeError, 'object'],
      [{ video: { renderDimensions: { low: ['bar'] } } }, 'whose .video.renderDimensions.low is an Array', TypeError, 'object'],
      [{ video: { renderDimensions: { standard: null } } }, 'whose .video.renderDimensions.standard is null', TypeError, 'object'],
      [{ video: { renderDimensions: { standard: 2 } } }, 'whose .video.renderDimensions.standard is not an object', TypeError, 'object'],
      [{ video: { renderDimensions: { standard: ['bar'] } } }, 'whose .video.renderDimensions.standard is an Array', TypeError, 'object'],
      [{ video: { renderDimensions: { high: { width: 'foo', height: 100 } } } }, 'whose .video.renderDimensions.high.width is not a number', TypeError, 'number'],
      [{ video: { renderDimensions: { high: { width: 200, height: false } } } }, 'whose .video.renderDimensions.high.height is not a number', TypeError, 'number'],
      [{ video: { renderDimensions: { high: { width: 200, height: NaN } } } }, 'whose .video.renderDimensions.high.height is NaN', TypeError, 'number'],
      [{ video: { renderDimensions: { low: { width: 'foo', height: 100 } } } }, 'whose .video.renderDimensions.low.width is not a number', TypeError, 'number'],
      [{ video: { renderDimensions: { low: { width: NaN, height: 100 } } } }, 'whose .video.renderDimensions.low.width is NaN', TypeError, 'number'],
      [{ video: { renderDimensions: { low: { width: 200, height: false } } } }, 'whose .video.renderDimensions.low.height is not a number', TypeError, 'number'],
      [{ video: { renderDimensions: { standard: { width: 'foo', height: 100 } } } }, 'whose .video.renderDimensions.standard.width is not a number', TypeError, 'number'],
      [{ video: { renderDimensions: { standard: { width: 200, height: false } } } }, 'whose .video.renderDimensions.standard.height is not a number', TypeError, 'number'],
      [{ video: { renderDimensions: { standard: { width: 200, height: false } } } }, 'whose .video.renderDimensions.standard.height is not a number', TypeError, 'number'],
      [{ video: { clientTrackSwitchOffControl: 2 } }, `whose .video.clientTrackSwitchOffControl is not one of ${clientTrackSwitchOffControls.join(', ')}`, RangeError, clientTrackSwitchOffControls],
      [{ video: { clientTrackSwitchOffControl: 'foo' } }, `whose .video.clientTrackSwitchOffControl is not one of ${clientTrackSwitchOffControls.join(', ')}`, RangeError, clientTrackSwitchOffControls],
      [{ video: { clientTrackSwitchOffControl: 'auto', maxTracks: 5 } }, 'which specified both maxTracks and clientTrackSwitchOffControl', Error, 'options.bandwidthProfile.video.maxTracks is deprecated. Use options.bandwidthProfile.video.clientTrackSwitchOffControl instead.'],
      [{ video: { clientTrackSwitchOffControl: 'manual', maxTracks: 5 } }, 'which specified both maxTracks and clientTrackSwitchOffControl', Error, 'options.bandwidthProfile.video.maxTracks is deprecated. Use options.bandwidthProfile.video.clientTrackSwitchOffControl instead.'],
      [{ video: { contentPreferencesMode: 2 } }, `whose .video.videoContentPreferences is not one of ${contentPreferencesModes.join(', ')}`, RangeError, contentPreferencesModes],
      [{ video: { contentPreferencesMode: 'foo' } }, `whose .video.videoContentPreferences is not one of ${contentPreferencesModes.join(', ')}`, RangeError, contentPreferencesModes],
      [{ video: { contentPreferencesMode: 'auto', renderDimensions: {} } }, 'which specified both contentPreferences and renderDimensions', Error, 'options.bandwidthProfile.video.renderDimensions is deprecated. Use options.bandwidthProfile.video.contentPreferencesMode instead.'],
      [{ video: { contentPreferencesMode: 'manual', renderDimensions: {} } }, 'which specified both contentPreferences and renderDimensions', Error, 'options.bandwidthProfile.video.renderDimensions is deprecated. Use options.bandwidthProfile.video.contentPreferencesMode instead.'],
    ].forEach(([bandwidthProfile, scenario, ExpectedError, expectedTypeOrValues]) => {
      context(scenario, () => {
        it(`should reject the CancelablePromise with a ${ExpectedError.name}`, async () => {
          const cancelablePromise = connect(token, {
            bandwidthProfile,
            iceServers: [],
            signaling
          });
          let error;
          let expectedErrorMessage = 'options.bandwidthProfile';

          if (bandwidthProfile && typeof bandwidthProfile === 'object' && !Array.isArray(bandwidthProfile)) {
            expectedErrorMessage += '.video';
            if (bandwidthProfile.video && typeof bandwidthProfile.video === 'object' && !Array.isArray(bandwidthProfile.video)) {
              expectedErrorMessage += `.${Object.keys(bandwidthProfile.video)[0]}`;
              if (bandwidthProfile.video.renderDimensions
                && typeof bandwidthProfile.video.renderDimensions === 'object'
                && !Array.isArray(bandwidthProfile.video.renderDimensions)) {
                const prop = Object.keys(bandwidthProfile.video.renderDimensions)[0];
                expectedErrorMessage += `.${prop}`;
                if (bandwidthProfile.video.renderDimensions[prop]
                  && typeof bandwidthProfile.video.renderDimensions[prop] === 'object'
                  && !Array.isArray(bandwidthProfile.video.renderDimensions[prop])) {
                  const keys = Object.keys(bandwidthProfile.video.renderDimensions[prop]);
                  expectedErrorMessage += typeof bandwidthProfile.video.renderDimensions[prop][keys[0]] === 'number' && !isNaN(bandwidthProfile.video.renderDimensions[prop][keys[0]])
                    ? `.${keys[1]}`
                    : `.${keys[0]}`;
                }
              }
            }
          }

          if (ExpectedError === TypeError) {
            expectedErrorMessage += ` must be ${a(expectedTypeOrValues)} ${expectedTypeOrValues}`;
          } else if (typeof expectedTypeOrValues === 'string') {
            expectedErrorMessage = expectedTypeOrValues;
          } else {
            expectedErrorMessage += ` must be one of ${expectedTypeOrValues.join(', ')}`;
          }

          try {
            await cancelablePromise;
          } catch (error_) {
            error = error_;
          } finally {
            assert(error instanceof ExpectedError);
            assert.equal(error.message, expectedErrorMessage);
          }
        });
      });
    });

    ['foo', ['bar']].forEach(bandwidthProfile => {
      context(`that is ${Array.isArray(bandwidthProfile) ? 'an Array' : 'not an object'}`, () => {
        it('should reject the CancelablePromise with a TypeError', async () => {
          const cancelablePromise = connect(token, {
            bandwidthProfile,
            iceServers: [],
            signaling
          });
          let error;

          try {
            await cancelablePromise;
          } catch (error_) {
            error = error_;
          } finally {
            assert(error instanceof TypeError);
          }
        });
      });
    });
  });

  describe('called with ConnectOptions#region', () => {
    ['de1', 'gll'].forEach(region => {
      it(`generates correct serverUrl for the region "${region}"`, () => {
        const mockSignaling = new Signaling();
        mockSignaling.connect = () => Promise.resolve(() => new RoomSignaling());
        const signaling = sinon.spy(() => mockSignaling);

        connect(token, {
          iceServers: [],
          signaling,
          region
        });

        const options = signaling.args[0][1];
        assert.equal(options.wsServer, `wss://${region === 'gll'
          ? 'global' : region}.vss.twilio.com/signaling`);
      });
    });
  });

  describe('called with ConnectOptions#environment', () => {
    ['dev', 'prod'].forEach(environment => {
      it(`generates correct serverUrl for the environment "${environment}"`, () => {
        const mockSignaling = new Signaling();
        mockSignaling.connect = () => Promise.resolve(() => new RoomSignaling());
        const signaling = sinon.spy(() => mockSignaling);

        connect(token, {
          iceServers: [],
          signaling,
          environment
        });

        const options = signaling.args[0][1];
        assert.equal(options.wsServer, `wss://global.vss.${environment === 'prod' ?
          '' : `${environment}.`}twilio.com/signaling`);
      });
    });
  });

  describe('QualityAlertManager', () => {
    let stop;

    beforeEach(() => {
      stop = sinon.spy(QualityAlertManager.prototype, 'stop');
    });

    afterEach(() => {
      stop.restore();
    });

    it('gives the Room a QualityAlertManager', async () => {
      const mockSignaling = new Signaling();
      mockSignaling.connect = () => Promise.resolve(() => new RoomSignaling());
      const room = await connect(token, { signaling: function() { return mockSignaling; }, createLocalTracks: () => Promise.resolve([]), iceServers: [], insights: false, tracks: [] });
      assert(room._qualityAlertManager instanceof QualityAlertManager);
      assert.deepStrictEqual(room.qualityAlerts, []);
      sinon.assert.notCalled(stop);
      room.disconnect();
    });

    it('defaults ConnectOptions.speakingWhileMutedAlert to false', async () => {
      const mockSignaling = new Signaling();
      mockSignaling.connect = () => Promise.resolve(() => new RoomSignaling());
      const room = await connect(token, { signaling: function() { return mockSignaling; }, createLocalTracks: () => Promise.resolve([]), iceServers: [], insights: false, tracks: [] });
      assert.strictEqual(room._options.speakingWhileMutedAlert, false);
      room.disconnect();
    });

    it('stops the QualityAlertManager when connecting fails', async () => {
      const mockSignaling = new Signaling();
      mockSignaling.connect = () => Promise.reject(new Error('foo'));
      await assert.rejects(connect(token, { signaling: function() { return mockSignaling; }, createLocalTracks: () => Promise.resolve([]), iceServers: [], insights: false, tracks: [] }));
      sinon.assert.calledOnce(stop);
    });

    it('publishes the changes of the QualityAlertManager to Insights', async () => {
      const changed = sinon.stub(telemetry.qualityAlerts, 'changed');
      const mockSignaling = new Signaling();
      mockSignaling.connect = () => Promise.resolve(() => new RoomSignaling());
      const room = await connect(token, { signaling: function() { return mockSignaling; }, createLocalTracks: () => Promise.resolve([]), iceServers: [], insights: false, tracks: [] });
      try {
        room._qualityAlertManager.raise({ alertType: 'high-rtt', severity: 'warning' });
        sinon.assert.calledOnce(changed);
        sinon.assert.calledWithExactly(changed, room.qualityAlerts, []);
      } finally {
        room.disconnect();
        changed.restore();
      }
    });
  });

  describe('ConnectionSlowAlert', () => {
    let spies;

    beforeEach(() => {
      spies = ['start', 'onSignalingConnected', 'stop'].map(method => sinon.spy(ConnectionSlowAlert.prototype, method));
    });

    afterEach(() => {
      spies.forEach(spy => spy.restore());
    });

    function connectOptions(mockSignaling, createLocalTracks = () => Promise.resolve([])) {
      return { signaling: function() { return mockSignaling; }, createLocalTracks, iceServers: [], insights: false };
    }

    it('starts timing after the local Tracks are acquired, and is given the RoomSignaling when it connects', async () => {
      const [start, onSignalingConnected] = spies;
      const tracks = defer();
      const roomSignaling = new RoomSignaling();
      const mockSignaling = new Signaling();
      mockSignaling.connect = () => Promise.resolve(() => roomSignaling);
      const promise = connect(token, connectOptions(mockSignaling, () => tracks.promise));
      await Promise.resolve();
      sinon.assert.notCalled(start);

      tracks.resolve([]);
      const room = await promise;
      sinon.assert.calledOnce(start);
      sinon.assert.calledWith(onSignalingConnected, roomSignaling);
      room.disconnect();
    });

    it('stops waiting for a media connection when the Room disconnects', async () => {
      const [, , stop] = spies;
      const roomSignaling = Object.assign(new RoomSignaling(), { mediaRegion: 'us1' });
      const listenerCount = roomSignaling.listenerCount('iceConnectionStateChanged');
      const mockSignaling = new Signaling();
      mockSignaling.connect = () => Promise.resolve(() => roomSignaling);
      const room = await connect(token, connectOptions(mockSignaling));
      sinon.assert.notCalled(stop);
      assert.strictEqual(roomSignaling.listenerCount('iceConnectionStateChanged'), listenerCount + 1);

      room._signaling.preempt('disconnected');
      sinon.assert.calledOnce(stop);
      assert.strictEqual(roomSignaling.listenerCount('iceConnectionStateChanged'), listenerCount);
    });

    it('has the Room report a warning raised while connecting, until a media connection is established', async () => {
      const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        const signalingConnected = defer();
        const roomSignaling = Object.assign(new RoomSignaling(), { mediaRegion: 'us1', iceConnectionState: 'checking' });
        const mockSignaling = new Signaling();
        mockSignaling.connect = () => Promise.resolve(() => signalingConnected.promise);
        const promise = connect(token, connectOptions(mockSignaling));
        await new Promise(resolve => setImmediate(resolve));
        sinon.assert.calledOnce(spies[0]);
        clock.tick(10000);
        signalingConnected.resolve(roomSignaling);
        const room = await promise;
        assert.deepStrictEqual(room.qualityAlerts.map(({ alertType, severity }) => `${alertType} ${severity}`), ['connection-slow warning']);

        roomSignaling.iceConnectionState = 'connected';
        roomSignaling.emit('iceConnectionStateChanged');
        assert.deepStrictEqual(room.qualityAlerts, []);
        room.disconnect();
      } finally {
        clock.restore();
      }
    });

    it('publishes a warning raised while connecting to Insights before connect resolves', async () => {
      const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const changed = sinon.stub(telemetry.qualityAlerts, 'changed');
      let room;
      try {
        const signalingConnected = defer();
        const roomSignaling = Object.assign(new RoomSignaling(), { mediaRegion: 'us1', iceConnectionState: 'checking' });
        const mockSignaling = new Signaling();
        mockSignaling.connect = () => Promise.resolve(() => signalingConnected.promise);
        const promise = connect(token, connectOptions(mockSignaling));
        await new Promise(resolve => setImmediate(resolve));
        clock.tick(10000);
        sinon.assert.calledOnce(changed);
        const [currentAlerts, previousAlerts] = changed.args[0];
        assert.deepStrictEqual(currentAlerts.map(({ alertType, severity }) => `${alertType} ${severity}`), ['connection-slow warning']);
        assert.deepStrictEqual(previousAlerts, []);

        signalingConnected.resolve(roomSignaling);
        room = await promise;
        sinon.assert.calledOnce(changed);
      } finally {
        if (room) {
          room.disconnect();
        }
        changed.restore();
        clock.restore();
      }
    });

    it('is stopped when connecting fails', async () => {
      const [, onSignalingConnected, stop] = spies;
      const mockSignaling = new Signaling();
      mockSignaling.connect = () => Promise.reject(new Error('foo'));
      await assert.rejects(connect(token, connectOptions(mockSignaling)));
      sinon.assert.notCalled(onSignalingConnected);
      sinon.assert.calledOnce(stop);
    });
  });

  describe('called with ConnectOptions#preferredVideoCodecs = auto', () => {
    it('throws when ConnectOptions has maxVideoBitrate', async () => {
      const mockSignaling = new Signaling();
      mockSignaling.connect = () => Promise.resolve(() => new RoomSignaling());
      function signaling() {
        return mockSignaling;
      }

      let errorThrown = null;
      try {
        await connect(token, {
          signaling,
          iceServers: [],
          tracks: [],
          preferredVideoCodecs: 'auto',
          maxVideoBitrate: 100
        });

        assert(false);
      } catch (error) {
        errorThrown = error;
      }

      assert(errorThrown);
      assert(errorThrown instanceof TypeError);
      assert(errorThrown.message, 'Illegal call to connect: ConnectOptions "maxVideoBitrate" is not compatible with "preferredVideoCodecs=auto"');
    });
  });

  describe('called without ConnectOptions#tracks', () => {
    it('automatically acquires LocalTracks', () => {
      const createLocalTracks = sinon.spy();
      connect(token, { createLocalTracks, iceServers: [] });
      assert(createLocalTracks.calledOnce);
    });

    it('passes the getUserMedia option to createLocalTracks()', () => {
      const createLocalTracks = sinon.spy();
      const getUserMedia = sinon.spy();
      connect(token, { createLocalTracks, getUserMedia });
      assert(createLocalTracks.calledOnce);
      assert(createLocalTracks.calledWith(sinon.match({
        getUserMedia
      })));
    });

    describe('and then immediately canceled by calling .cancel()', () => {
      it('calls .stop() on the LocalTracks', async () => {
        const stream = await fakeGetUserMedia({ audio: true, video: true });
        const localTracks = stream.getTracks().map(track => new FakeLocalTrack(track));
        // eslint-disable-next-line require-await
        async function createLocalTracks() {
          return localTracks;
        }
        const promise = connect(token, { createLocalTracks, iceServers: [] });
        promise.cancel();
        try {
          await promise;
          throw new Error('Unexpected resolution');
        } catch (error) {
          localTracks.forEach(track => assert(track.stop.calledOnce));
        }
      });
    });

    describe('when it succeeds', () => {
      it('sets shouldStopLocalTracks on the LocalParticipant', async () => {
        const stream = await fakeGetUserMedia({ audio: true, video: true });
        const tracks = stream.getTracks().map(track => new FakeLocalTrack(track));
        // eslint-disable-next-line require-await
        async function createLocalTracks() {
          return tracks;
        }

        const mockSignaling = new Signaling();
        mockSignaling.connect = () => Promise.resolve(() => new RoomSignaling());
        function signaling() {
          return mockSignaling;
        }

        let shouldStopLocalTracks;
        function LocalParticipant(localParticipantSignaling, localTracks, options) {
          shouldStopLocalTracks = options.shouldStopLocalTracks;
          this._signaling = localParticipantSignaling;
          this.audioTracks = new Map();
          this.on = () => {};
        }

        await connect(token, {
          LocalParticipant,
          createLocalTracks,
          iceServers: [],
          signaling
        });

        assert.equal(shouldStopLocalTracks, true);
      });
    });
  });

  describe('called with ConnectOptions#tracks', () => {
    function LocalTrack(track) {
      FakeLocalTrack.call(this, track, true);
    }

    describe('when ConnectOptions#tracks is', () => {
      [
        ['not an array', () => 'non-array argument', true],
        ['neither an array of LocalTracks nor an array of MediaStreamTracks', () => [{ foo: 'bar' }], true],
        ['an array of LocalTracks', () => [
          new LocalTrack(new FakeMediaStreamTrack('audio')),
          new LocalTrack(new FakeMediaStreamTrack('video'))
        ], false],
        ['an array of MediaStreamTracks', () => [
          new FakeMediaStreamTrack('audio'),
          new FakeMediaStreamTrack('video')
        ], false]
      ].forEach(([scenario, getTracks, shouldFail]) => {
        const mockSignaling = new Signaling();
        mockSignaling.connect = () => Promise.resolve(() => new RoomSignaling());

        let createLocalTracks;
        let tracks;

        function LocalParticipant(localParticipantSignaling) {
          this._signaling = localParticipantSignaling;
          this.audioTracks = new Map();
          this.on = () => {};
        }

        function signaling() {
          return mockSignaling;
        }

        context(scenario, () => {
          before(() => {
            tracks = getTracks();
            createLocalTracks = sinon.spy(() => Promise.resolve(tracks));
          });

          if (shouldFail) {
            it('should reject with a TypeError', async () => {
              try {
                await connect(token, {
                  createLocalTracks,
                  LocalAudioTrack: FakeLocalTrack,
                  LocalParticipant,
                  LocalVideoTrack: FakeLocalTrack,
                  MediaStreamTrack: FakeMediaStreamTrack,
                  iceServers: [],
                  signaling,
                  tracks
                });
              } catch (error) {
                assert(error instanceof TypeError);
                return;
              }
              throw new Error('Unexpected connect');
            });
            return;
          }

          it('should call createLocalTracks with the corresponding LocalTracks', async () => {
            await connect(token, {
              createLocalTracks,
              LocalAudioTrack: LocalTrack,
              LocalParticipant,
              LocalVideoTrack: LocalTrack,
              MediaStreamTrack: FakeMediaStreamTrack,
              iceServers: [],
              signaling,
              tracks
            });

            assert.deepEqual(createLocalTracks.args[0][0].tracks,
              tracks.map(track => track instanceof LocalTrack
                ? track : new LocalTrack(track)));
          });
        });
      });
    });

    describe('when it succeeds', () => {
      it('does not set shouldStopLocalTracks on the LocalParticipant', async () => {
        const stream = await fakeGetUserMedia({ audio: true, video: true });
        const tracks = stream.getTracks().map(track => new FakeLocalTrack(track));
        // eslint-disable-next-line require-await
        async function createLocalTracks() {
          return tracks;
        }

        const mockSignaling = new Signaling();
        mockSignaling.connect = () => Promise.resolve(() => new RoomSignaling());
        function signaling() {
          return mockSignaling;
        }

        let shouldStopLocalTracks;
        function LocalParticipant(localParticipantSignaling, localTracks, options) {
          shouldStopLocalTracks = options.shouldStopLocalTracks;
          this._signaling = localParticipantSignaling;
          this.audioTracks = new Map();
          this.on = () => {};
        }

        await connect(token, {
          createLocalTracks,
          LocalAudioTrack: FakeLocalTrack,
          LocalParticipant,
          LocalVideoTrack: FakeLocalTrack,
          iceServers: [],
          tracks,
          signaling
        });
        assert.equal(shouldStopLocalTracks, false);
      });
    });
  });
});

function FakeLocalTrack(mediaStreamTrack, shouldNotCreateStop) {
  EventEmitter.call(this);
  this.id = mediaStreamTrack.id;
  this.kind = mediaStreamTrack.kind;
  this.mediaStreamTrack = mediaStreamTrack;
  if (!shouldNotCreateStop) {
    this.stop = sinon.spy();
  }
  this._signaling = { id: mediaStreamTrack.id };
}
inherits(FakeLocalTrack, EventEmitter);
