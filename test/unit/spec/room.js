'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const sinon = require('sinon');

const Room = require('../../../lib/room');
const QualityAlertManager = require('../../../lib/qualityalerts/qualityalertmanager');
const SpeakingWhileMutedAlert = require('../../../lib/qualityalerts/speakingwhilemutedalert');
const LocalParticipant = require('../../../lib/localparticipant');
const ParticipantSignaling = require('../../../lib/signaling/participant');
const LocalParticipantSignaling = require('../../../lib/signaling/v2/localparticipant');
const RemoteParticipantSignaling = require('../../../lib/signaling/remoteparticipant');
const RoomSignaling = require('../../../lib/signaling/room');
const telemetry = require('../../../lib/insights/telemetry');

const {
  MediaConnectionError,
  MediaDTLSTransportFailedError,
  SignalingConnectionDisconnectedError
} = require('../../../lib/util/twilio-video-errors');

const log = require('../../lib/fakelog');

describe('Room', () => {
  const options = { log: log };
  const localParticipantSignaling = new LocalParticipantSignaling('PAXXX', 'client');
  const localParticipant = new LocalParticipant(localParticipantSignaling, [], { log });

  let room;
  let signaling;

  beforeEach(() => {
    signaling = new RoomSignaling(localParticipantSignaling, 'RM123', 'foo');
    room = new Room(localParticipant, signaling, options);
  });

  describe('#disconnect()', () => {
    it('should return the Room', () => {
      assert.equal(room, room.disconnect());
    });

    [
      'connected',
      'reconnecting',
      'disconnected'
    ].forEach(state => {
      describe(`called in state "${state}"`, () => {
        if (state === 'disconnected') {
          it('should not trigger a "disconnected" event on the Room', () => {
            const spy = sinon.spy();
            room.disconnect();
            room.on('disconnected', spy);
            room.disconnect();
            assert.equal(spy.callCount, 0);
          });
          return;
        }

        it('should trigger "disconnected" event on the Room with the Room as the argument', () => {
          if (state === 'reconnecting') {
            signaling.preempt('reconnecting');
          }
          const spy = sinon.spy();
          room.on('disconnected', spy);
          room.disconnect();
          assert.equal(spy.callCount, 1);
          assert.equal(spy.args[0][0], room);
        });
      });
    });
  });

  describe('LocalParticipant events', () => {
    it('should re-emit trackWarning events', () => {
      const publication = { track: { sid: 'bar' } };
      const handler = sinon.stub();
      room.on('trackWarning', handler);
      localParticipant.emit('trackWarning', 'fooWarning', publication);
      sinon.assert.calledWith(handler, 'fooWarning', publication, localParticipant);
    });

    it('should re-emit trackWarningsCleared events', () => {
      const publication = { track: { sid: 'bar' } };
      const handler = sinon.stub();
      room.on('trackWarningsCleared', handler);
      localParticipant.emit('trackWarningsCleared', publication);
      sinon.assert.calledWith(handler, publication, localParticipant);
    });
  });

  describe('RemoteParticipant events', () => {
    let participants;
    let track;

    beforeEach(() => {
      track = {};
      [
        new RemoteParticipantSignaling('PA000', 'foo'),
        new RemoteParticipantSignaling('PA111', 'bar')
      ].forEach(signaling.connectParticipant.bind(signaling));
      participants = { };
      room.participants.forEach(participant => {
        participants[participant.identity] = participant;
      });
    });

    it('should re-emit RemoteParticipant "participantReconnected" for matching RemoteParticipant only', () => {
      const spy = sinon.spy();
      room.on('participantReconnected', spy);

      participants.foo.emit('reconnected');
      assert.equal(spy.callCount, 1);
      assert(spy.calledWith(participants.foo));
    });

    it('should re-emit RemoteParticipant "participantReconnecting" for matching RemoteParticipant only', () => {
      const spy = sinon.spy();
      room.on('participantReconnecting', spy);

      participants.foo.emit('reconnecting');
      assert.equal(spy.callCount, 1);
      assert(spy.calledWith(participants.foo));
    });

    it('should re-emit RemoteParticipant trackDimensionsChanged for matching RemoteParticipant only', () => {
      const spy = sinon.spy();
      room.on('trackDimensionsChanged', spy);

      participants.foo.emit('trackDimensionsChanged', track);
      assert.equal(spy.callCount, 1);
      assert(spy.calledWith(track, participants.foo));
    });

    it('should re-emit RemoteParticipant trackDisabled for matching RemoteParticipant only', () => {
      const spy = sinon.spy();
      room.on('trackDisabled', spy);

      participants.foo.emit('trackDisabled', track);
      assert.equal(spy.callCount, 1);
      assert(spy.calledWith(track, participants.foo));
    });

    it('should re-emit RemoteParticipant trackEnabled for matching RemoteParticipant only', () => {
      const spy = sinon.spy();
      room.on('trackEnabled', spy);

      participants.foo.emit('trackEnabled', track);
      assert.equal(spy.callCount, 1);
      assert(spy.calledWith(track, participants.foo));
    });

    it('should re-emit RemoteParticipant trackMessage for matching RemoteParticipant only', () => {
      const spy = sinon.spy();
      room.on('trackMessage', spy);

      const message = {};
      participants.foo.emit('trackMessage', message, track);
      assert.equal(spy.callCount, 1);
      assert(spy.calledWith(message, track, participants.foo));
    });

    it('should re-emit RemoteParticipant trackPublished for matching RemoteParticipant only', () => {
      const spy = sinon.spy();
      room.on('trackPublished', spy);

      const publication = {};
      participants.foo.emit('trackPublished', publication);
      assert.equal(spy.callCount, 1);
      assert(spy.calledWith(publication, participants.foo));
    });

    it('should re-emit RemoteParticipant trackStarted for matching RemoteParticipant only', () => {
      const spy = sinon.spy();
      room.on('trackStarted', spy);

      participants.foo.emit('trackStarted', track);
      assert.equal(spy.callCount, 1);
      assert(spy.calledWith(track, participants.foo));
    });

    it('should re-emit RemoteParticipants trackSubscribed event for matching RemoteParticipant only', () => {
      const spy = sinon.spy();
      room.on('trackSubscribed', spy);

      participants.foo.emit('trackSubscribed', track);
      assert.equal(spy.callCount, 1);
      assert(spy.calledWith(track, participants.foo));
    });

    it('should re-emit RemoteParticipants trackSubscriptionFailed event for matching RemoteParticipant only', () => {
      const spy = sinon.spy();
      room.on('trackSubscriptionFailed', spy);

      const error = {};
      const publication = {};
      participants.bar.emit('trackSubscriptionFailed', error, publication);
      assert.equal(spy.callCount, 1);
      assert(spy.calledWith(error, publication, participants.bar));
    });

    it('should re-emit RemoteParticipant trackUnpublished for matching RemoteParticipant only', () => {
      const spy = sinon.spy();
      room.on('trackUnpublished', spy);

      const publication = {};
      participants.foo.emit('trackUnpublished', publication);
      assert.equal(spy.callCount, 1);
      assert(spy.calledWith(publication, participants.foo));
    });

    it('should re-emit RemoteParticipants trackUnsubscribed event for matching RemoteParticipant only', () => {
      const spy = sinon.spy();
      room.on('trackUnsubscribed', spy);

      const publication = {};
      participants.bar.emit('trackUnsubscribed', track, publication);
      assert.equal(spy.callCount, 1);
      assert(spy.calledWith(track, publication, participants.bar));
    });

    it('should not re-emit RemoteParticipant events if the RemoteParticipant is no longer in the room', () => {
      participants.foo.emit('disconnected');

      const spy = sinon.spy();
      room.on('trackDimensionsChanged', spy);
      room.on('trackDisabled', spy);
      room.on('trackEnabled', spy);
      room.on('trackMessage', spy);
      room.on('trackPublished', spy);
      room.on('trackStarted', spy);
      room.on('trackSubscribed', spy);
      room.on('trackSubscriptionFailed', spy);
      room.on('trackUnpublished', spy);
      room.on('trackUnsubscribed', spy);

      participants.foo.emit('trackDimensionsChanged');
      participants.foo.emit('trackDisabled');
      participants.foo.emit('trackEnabled');
      participants.foo.emit('trackMessage');
      participants.foo.emit('trackPublished');
      participants.foo.emit('trackStarted');
      participants.foo.emit('trackSubscribed');
      participants.foo.emit('trackSubscriptionFailed');
      participants.foo.emit('trackUnpublished');
      participants.foo.emit('trackUnsubscribed');
      assert.equal(spy.callCount, 0);
    });
  });

  describe('RoomSignaling state changed to "disconnected"', () => {
    context('when triggered due to unexpected connection loss', () => {
      it('should trigger the same event on the Room with itself and a SignalingConnectionDisconnectedError as the arguments', () => {
        const spy = sinon.spy();
        room.on('disconnected', spy);
        signaling.preempt('disconnected', null, [new SignalingConnectionDisconnectedError()]);
        assert.equal(spy.callCount, 1);
        assert.equal(spy.args[0][0], room);
        assert(spy.args[0][1] instanceof SignalingConnectionDisconnectedError);
        assert.equal(spy.args[0][1].code, 53001);
      });
    });

    context('telemetry', () => {
      const disconnectedEvent = { group: 'room', name: 'disconnected' };
      let errorSpy;
      let infoSpy;

      beforeEach(() => {
        errorSpy = sinon.spy(telemetry, 'error');
        infoSpy = sinon.spy(telemetry, 'info');
      });

      afterEach(() => {
        errorSpy.restore();
        infoSpy.restore();
      });

      it('should emit a room error event with the error code and message before the room disconnected event', () => {
        signaling.preempt('disconnected', null, [new MediaConnectionError()]);
        sinon.assert.calledOnce(errorSpy);
        sinon.assert.calledWithExactly(errorSpy, {
          group: 'room',
          name: 'error',
          payload: { code: 53405, message: 'Media connection failed or Media activity ceased' }
        });
        sinon.assert.calledWithExactly(infoSpy, disconnectedEvent);
        assert(errorSpy.calledBefore(infoSpy.withArgs(disconnectedEvent)));
      });

      it('should emit only the room disconnected event when disconnected without an error', () => {
        signaling.preempt('disconnected');
        sinon.assert.notCalled(errorSpy);
        sinon.assert.calledWithExactly(infoSpy, disconnectedEvent);
      });
    });

    it('should unsubscribe all the RemoteParticipants\' RemoteTracks', () => {
      [
        new RemoteParticipantSignaling('PA000', 'foo'),
        new RemoteParticipantSignaling('PA111', 'bar')
      ].forEach(signaling.connectParticipant.bind(signaling));

      const participants = {};
      room.participants.forEach(participant => {
        participant._unsubscribeTracks = sinon.spy();
        participants[participant.identity] = participant;
      });
      signaling.preempt('disconnected');
      sinon.assert.calledOnce(participants.foo._unsubscribeTracks);
      sinon.assert.calledOnce(participants.bar._unsubscribeTracks);
    });
  });

  describe('RoomSignaling state changed to "reconnecting"', () => {
    [
      MediaConnectionError,
      SignalingConnectionDisconnectedError
    ].forEach(ReconnectingError => {
      context(`with a ${ReconnectingError.name}`, () => {
        const error = new ReconnectingError();
        it(`should trigger the same event on the Room asynchronously with the ${ReconnectingError.name} (${error.code}, "${error.message}")`, () => {
          const reconnectingPromise = new Promise(resolve => room.once('reconnecting', error => {
            assert(error instanceof ReconnectingError);
            resolve();
          }));
          signaling.preempt('reconnecting', null, [error]);
          return reconnectingPromise;
        });
      });
    });
  });

  describe('RoomSignaling state changed to "connected"', () => {
    it('should trigger the "reconnected" event on the Room', () => {
      signaling.preempt('reconnecting');
      var connectedPromise = new Promise(resolve => room.once('reconnected', resolve));
      signaling.preempt('connected');
      return connectedPromise;
    });
  });

  describe('qualityAlerts', () => {
    const alert = { alertType: 'high-rtt', severity: 'warning', participantSid: 'PA000', trackSid: 'MT000', trackType: 'audio' };
    let manager;

    beforeEach(() => {
      manager = new QualityAlertManager();
      room = new Room(localParticipant, signaling, options, manager);
    });

    it('is initially an empty frozen array', () => {
      assert.deepStrictEqual(room.qualityAlerts, []);
      assert(Object.isFrozen(room.qualityAlerts));
    });

    it('re-emits the QualityAlertManager\'s changes as "qualityAlertsChanged"', () => {
      const spy = sinon.spy();
      room.on('qualityAlertsChanged', spy);
      manager.raise(alert);
      sinon.assert.calledOnce(spy);
      assert.strictEqual(spy.args[0][0], room.qualityAlerts);
      assert.deepStrictEqual(spy.args[0][1], []);
      assert.strictEqual(room.qualityAlerts[0].alertType, 'high-rtt');
    });

    context('when a RemoteParticipant is connected', () => {
      let participantSignaling;
      let participant;

      beforeEach(() => {
        participantSignaling = new RemoteParticipantSignaling('PA000', 'foo');
        signaling.connectParticipant(participantSignaling);
        participant = room.participants.get('PA000');
        manager.raise(alert);
      });

      it('clears the alerts about it after "participantDisconnected"', () => {
        const alertsWhenEmitted = [];
        room.on('participantDisconnected', () => alertsWhenEmitted.push(room.qualityAlerts.length));
        participantSignaling.disconnect();
        assert.deepStrictEqual(alertsWhenEmitted, [1]);
        assert.deepStrictEqual(room.qualityAlerts, []);
      });

      [
        ['trackUnpublished', () => [{ trackSid: 'MT000' }]],
        ['trackUnsubscribed', () => [{}, { trackSid: 'MT000' }]]
      ].forEach(([event, makeArgs]) => {
        it(`clears the alerts about a RemoteTrack after "${event}"`, () => {
          const alertsWhenEmitted = [];
          room.on(event, () => alertsWhenEmitted.push(room.qualityAlerts.length));
          participant.emit(event, ...makeArgs());
          assert.deepStrictEqual(alertsWhenEmitted, [1]);
          assert.deepStrictEqual(room.qualityAlerts, []);
        });
      });

      it('still clears alerts after the application removes the Room\'s listeners', () => {
        room.removeAllListeners();
        participant.emit('trackUnpublished', { trackSid: 'MT000' });
        assert.deepStrictEqual(room.qualityAlerts, []);
      });
    });

    it('clears the alerts about a LocalTrack when it is unpublished', () => {
      manager.raise(alert);
      localParticipantSignaling.emit('trackRemoved', { sid: 'MT000' });
      assert.deepStrictEqual(room.qualityAlerts, []);
    });

    [true, false].forEach(speakingWhileMutedAlert => {
      it(`${speakingWhileMutedAlert ? 'creates and stops' : 'does not create'} the speaking-while-muted detector when ConnectOptions.speakingWhileMutedAlert is ${speakingWhileMutedAlert}`, () => {
        const stop = sinon.spy(SpeakingWhileMutedAlert.prototype, 'stop');
        try {
          const localParticipantSignaling = new LocalParticipantSignaling('PAXXX', 'client');
          const localParticipant = new LocalParticipant(localParticipantSignaling, [], { log });
          const signaling = new RoomSignaling(localParticipantSignaling, 'RM123', 'foo');
          room = new Room(localParticipant, signaling, Object.assign({ speakingWhileMutedAlert }, options), manager);
          signaling.disconnect();
          sinon.assert.callCount(stop, speakingWhileMutedAlert ? 1 : 0);
        } finally {
          stop.restore();
        }
      });
    });

    it('raises local-audio-track-stopped for a LocalAudioTrack that ends unexpectedly, until the Room disconnects', () => {
      const localParticipantSignaling = new LocalParticipantSignaling('PAXXX', 'client');
      const localParticipant = new LocalParticipant(localParticipantSignaling, [], { log });
      const signaling = new RoomSignaling(localParticipantSignaling, 'RM123', 'foo');
      room = new Room(localParticipant, signaling, options, manager);
      const track = Object.assign(new EventEmitter(), { _isEndedUnexpectedly: false });
      const publication = { kind: 'audio', track, trackSid: 'MT001' };
      localParticipant.audioTracks.set('MT001', publication);
      localParticipant.emit('trackPublished', publication);

      track._isEndedUnexpectedly = true;
      track.emit('endedUnexpectedlyChanged');
      assert.deepStrictEqual(room.qualityAlerts.map(({ alertType, participantSid, trackSid }) =>
        [alertType, participantSid, trackSid]), [['local-audio-track-stopped', localParticipant.sid, 'MT001']]);

      room.disconnect();
      assert.strictEqual(track.listenerCount('endedUnexpectedlyChanged'), 0);
    });

    it('holds changes while reconnecting and reports them after "reconnected"', async () => {
      const events = [];
      room.on('reconnected', () => events.push('reconnected'));
      room.on('qualityAlertsChanged', current => events.push(current.length));
      signaling.preempt('reconnecting');
      manager.raise(alert);
      assert.deepStrictEqual(room.qualityAlerts, []);
      signaling.preempt('connected');
      await new Promise(resolve => setTimeout(resolve));
      assert.deepStrictEqual(events, ['reconnected', 1]);
    });

    it('reports held changes before "disconnected", then reports no more changes', () => {
      const events = [];
      room.on('disconnected', () => events.push('disconnected'));
      room.on('qualityAlertsChanged', current => events.push(current.length));
      signaling.preempt('reconnecting');
      manager.raise(alert);
      signaling.preempt('disconnected');
      manager.clear(alert.alertType, alert.participantSid, alert.trackSid);
      assert.deepStrictEqual(events, [1, 'disconnected']);
      assert.strictEqual(room.qualityAlerts.length, 1);
    });

    it('has dtls-handshake-failure active when "disconnected" is emitted with a MediaDTLSTransportFailedError', () => {
      let alertsWhenEmitted;
      room.on('disconnected', () => { alertsWhenEmitted = room.qualityAlerts.map(({ alertType }) => alertType); });
      signaling.preempt('disconnected', null, [new MediaDTLSTransportFailedError()]);
      assert.deepStrictEqual(alertsWhenEmitted, ['dtls-handshake-failure']);
    });

    it('watches the RoomSignaling\'s media connections until it disconnects', () => {
      const peerConnectionManager = Object.assign(new EventEmitter(), { _peerConnections: new Map() });
      signaling._peerConnectionManager = peerConnectionManager;
      room = new Room(localParticipant, signaling, options, manager);
      assert.strictEqual(peerConnectionManager.listenerCount('peerConnectionCreated'), 1);
      signaling.preempt('disconnected');
      assert.strictEqual(peerConnectionManager.listenerCount('peerConnectionCreated'), 0);
    });

    it('evaluates network quality, audio levels and transport from the RoomSignaling\'s stats until it disconnects', () => {
      const statsPoller = new EventEmitter();
      signaling._statsPoller = statsPoller;
      room = new Room(localParticipant, signaling, options, manager);
      assert.strictEqual(statsPoller.listenerCount('stats'), 3);
      signaling.preempt('disconnected');
      assert.strictEqual(statsPoller.listenerCount('stats'), 0);
    });
  });

  describe('Object.keys', () => {
    let room;

    beforeEach(() => {
      const localParticipantSignaling = new ParticipantSignaling('PAXXX', 'client');
      const localParticipant = new LocalParticipant(localParticipantSignaling, [], { log });
      const signaling = new RoomSignaling(localParticipant, 'RM123', 'foo');
      room = new Room(localParticipant, signaling, options);
    });

    it('only returns public properties', () => {
      assert.deepEqual(Object.keys(room), [
        'dominantSpeaker',
        'isRecording',
        'localParticipant',
        'name',
        'participants',
        'qualityAlerts',
        'sid',
        'state',
        'mediaRegion'
      ]);
    });
  });

  describe('#toJSON', () => {
    let room;

    beforeEach(() => {
      const localParticipantSignaling = new ParticipantSignaling('PAXXX', 'client');
      const localParticipant = new LocalParticipant(localParticipantSignaling, [], { log });
      const signaling = new RoomSignaling(localParticipant, 'RM123', 'foo');
      room = new Room(localParticipant, signaling, options);
    });

    it('only returns public properties', () => {
      assert.deepEqual(room.toJSON(), {
        dominantSpeaker: room.dominantSpeaker ? room.dominantSpeaker.toJSON() : null,
        isRecording: room.isRecording,
        localParticipant: room.localParticipant.toJSON(),
        name: room.name,
        participants: {},
        qualityAlerts: [],
        sid: room.sid,
        state: room.state,
        mediaRegion: room.mediaRegion
      });
    });
  });
});
