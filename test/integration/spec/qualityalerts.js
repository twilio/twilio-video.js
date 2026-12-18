'use strict';

const assert = require('assert');

const { connect, createLocalAudioTrack, LocalAudioTrack } = require('../../../es5');
const defaults = require('../../lib/defaults');
const { isFirefox, isSafari } = require('../../lib/guessbrowser');
const { completeRoom, createRoom } = require('../../lib/rest');
const getToken = require('../../lib/token');
const { randomName, setupAliceAndBob, tracksPublished, tracksSubscribed, waitForSometime, waitUntil } = require('../../lib/util');

const second = 1000;

function findAlert(room, alertType, trackSid = null) {
  return room.qualityAlerts.find(alert => alert.alertType === alertType && alert.trackSid === trackSid);
}

// NOTE: A LocalAudioTrack that plays a tone, whose volume the test can change.
async function createToneTrack() {
  const audioContext = new AudioContext();
  await audioContext.resume();
  const gain = audioContext.createGain();
  const oscillator = audioContext.createOscillator();
  const destination = audioContext.createMediaStreamDestination();
  oscillator.connect(gain).connect(destination);
  oscillator.start();
  const track = new LocalAudioTrack(destination.stream.getAudioTracks()[0]);
  return {
    gain,
    track,
    stop() {
      track.stop();
      return audioContext.close();
    }
  };
}

async function connectToNewRoom(options) {
  const sid = await createRoom(randomName(), defaults.topology);
  try {
    const room = await connect(await getToken(randomName()), Object.assign({ name: sid }, options, defaults));
    return { room, sid };
  } catch (error) {
    await completeRoom(sid);
    throw error;
  }
}

async function getPublishedTrackSid(localParticipant) {
  await tracksPublished(localParticipant, 1, 'audio');
  return [...localParticipant.audioTracks.values()][0].trackSid;
}

describe('Call Quality Alerts', function() {
  // eslint-disable-next-line no-invalid-this
  this.timeout(120 * second);

  describe('local-audio-track-stopped', () => {
    let room;
    let sid;
    let track;

    beforeEach(async () => {
      track = await createLocalAudioTrack({ fake: true });
      ({ room, sid } = await connectToNewRoom({ tracks: [track] }));
    });

    afterEach(async () => {
      if (track) {
        track.stop();
      }
      if (room) {
        room.disconnect();
      }
      if (sid) {
        await completeRoom(sid);
      }
      room = sid = track = null;
    });

    it('is raised when the MediaStreamTrack ends unexpectedly, and cleared when the LocalAudioTrack restarts', async function() {
      // NOTE: Firefox does not call a MediaStreamTrack's listeners for an
      // "ended" event that the test fires. Safari restarts the LocalAudioTrack
      // itself when its MediaStreamTrack ends, which would race the test's
      // restart.
      if (isFirefox || isSafari) {
        // eslint-disable-next-line no-invalid-this
        this.skip();
      }
      const trackSid = await getPublishedTrackSid(room.localParticipant);
      const { mediaStreamTrack } = track;
      // NOTE: A browser fires "ended" when a microphone is unplugged, but not
      // when the application stops the MediaStreamTrack, so fire it here.
      mediaStreamTrack.stop();
      mediaStreamTrack.dispatchEvent(new Event('ended'));

      // NOTE: LocalParticipant emits "trackPublished" after the publication is
      // added, so the alert can follow the "ended" event.
      await waitUntil(() => !!findAlert(room, 'local-audio-track-stopped', trackSid), 'local-audio-track-stopped to be raised');
      const alert = findAlert(room, 'local-audio-track-stopped', trackSid);
      assert.strictEqual(alert.severity, 'error');
      assert.strictEqual(alert.participantSid, room.localParticipant.sid);
      assert.strictEqual(alert.trackType, 'audio');

      await track.restart();
      assert(!findAlert(room, 'local-audio-track-stopped', trackSid), 'local-audio-track-stopped was not cleared');
    });

    it('is not raised when the application stops the LocalAudioTrack', async () => {
      await getPublishedTrackSid(room.localParticipant);
      track.stop();
      // NOTE: Fire "ended" as an unplugged microphone would, to check that the
      // application's stop() still wins.
      track.mediaStreamTrack.dispatchEvent(new Event('ended'));
      await waitForSometime(2 * second);
      assert(!room.qualityAlerts.some(alert => alert.alertType === 'local-audio-track-stopped'));
    });
  });

  describe('speaking-while-muted', () => {
    let room;
    let sid;
    let tone;

    beforeEach(function() {
      // NOTE: Firefox does not resume an AudioContext inside our Docker
      // containers. Karma cannot give Safari the user gesture that Web Audio
      // needs.
      if (isFirefox || isSafari) {
        // eslint-disable-next-line no-invalid-this
        this.skip();
      }
    });

    afterEach(async () => {
      if (tone) {
        await tone.stop();
      }
      if (room) {
        room.disconnect();
        await completeRoom(sid);
      }
      room = null;
      tone = null;
    });

    it('is raised while the LocalAudioTrack is disabled and there is sound, and cleared on silence and when enabled', async () => {
      tone = await createToneTrack();
      ({ room, sid } = await connectToNewRoom({ tracks: [tone.track], speakingWhileMutedAlert: true }));
      const isRaised = () => !!findAlert(room, 'speaking-while-muted');
      const events = [];
      room.on('qualityAlertsChanged', (currentAlerts, previousAlerts) => events.push({ currentAlerts, previousAlerts }));
      const lastEvent = () => events[events.length - 1];
      const hasAlert = alerts => alerts.some(({ alertType }) => alertType === 'speaking-while-muted');

      tone.track.disable();
      await waitUntil(isRaised, 'speaking-while-muted to be raised', 15 * second);
      const alert = findAlert(room, 'speaking-while-muted');
      assert.strictEqual(alert.severity, 'warning');
      assert.strictEqual(alert.participantSid, room.localParticipant.sid);
      assert.strictEqual(alert.trackType, null);
      assert.strictEqual(lastEvent().currentAlerts, room.qualityAlerts);
      assert(events.some(({ currentAlerts, previousAlerts }) => hasAlert(currentAlerts) && !hasAlert(previousAlerts)),
        'qualityAlertsChanged did not report speaking-while-muted being raised');

      tone.gain.gain.value = 0;
      await waitUntil(() => !isRaised(), 'speaking-while-muted to be cleared on silence', 15 * second);

      tone.gain.gain.value = 1;
      await waitUntil(isRaised, 'speaking-while-muted to be raised again', 15 * second);

      const eventCount = events.length;
      tone.track.enable();
      assert(!isRaised(), 'speaking-while-muted was not cleared when the LocalAudioTrack was enabled');
      assert.strictEqual(events.length, eventCount + 1);
      assert.strictEqual(lastEvent().currentAlerts, room.qualityAlerts);
      assert(hasAlert(lastEvent().previousAlerts));
    });

    it('is not raised when ConnectOptions.speakingWhileMutedAlert is not set', async () => {
      tone = await createToneTrack();
      ({ room, sid } = await connectToNewRoom({ tracks: [tone.track] }));
      tone.track.disable();
      await waitForSometime(6 * second);
      assert(!findAlert(room, 'speaking-while-muted'));
    });
  });

  describe('constant-audio-input-level and constant-audio-output-level', () => {
    let aliceRoom;
    let bobRoom;
    let remoteTrack;
    let roomSid;
    let tone;

    beforeEach(function() {
      // NOTE: Karma cannot give Safari the user gesture that Web Audio needs.
      if (isSafari) {
        // eslint-disable-next-line no-invalid-this
        this.skip();
      }
    });

    afterEach(async () => {
      if (remoteTrack) {
        remoteTrack.detach();
      }
      if (tone) {
        await tone.stop();
      }
      [aliceRoom, bobRoom].forEach(room => room && room.disconnect());
      if (roomSid) {
        await completeRoom(roomSid);
      }
      aliceRoom = bobRoom = remoteTrack = roomSid = tone = null;
    });

    it('are raised for a constant tone, and cleared when it fades out', async function() {
      // NOTE: Firefox does not start an AudioContext without an audio output
      // device, as on the CI runners, and reports the level of local audio only.
      if (isFirefox) {
        // eslint-disable-next-line no-invalid-this
        this.skip();
      }
      tone = await createToneTrack();
      let aliceRemote;
      ({ aliceRoom, aliceRemote, bobRoom, roomSid } = await setupAliceAndBob({
        aliceOptions: { tracks: [tone.track] },
        bobOptions: { tracks: [] }
      }));
      const trackSid = await getPublishedTrackSid(aliceRoom.localParticipant);
      await tracksSubscribed(aliceRemote, 1);
      // NOTE: constant-audio-output-level is only evaluated while the
      // RemoteAudioTrack is played.
      remoteTrack = [...aliceRemote.audioTracks.values()][0].track;
      remoteTrack.attach();

      await waitUntil(() => findAlert(aliceRoom, 'constant-audio-input-level', trackSid)
        && findAlert(bobRoom, 'constant-audio-output-level', trackSid),
      'constant-audio-input-level and constant-audio-output-level to be raised', 30 * second);
      assert.strictEqual(findAlert(aliceRoom, 'constant-audio-input-level', trackSid).severity, 'warning');
      assert.strictEqual(findAlert(bobRoom, 'constant-audio-output-level', trackSid).participantSid, aliceRoom.localParticipant.sid);

      // NOTE: Fade the tone out, so that its level changes by more than the
      // threshold from each stats sample to the next.
      const { gain } = tone.gain;
      const { currentTime } = tone.gain.context;
      gain.setValueAtTime(1, currentTime);
      gain.exponentialRampToValueAtTime(0.01, currentTime + 30);
      await waitUntil(() => !findAlert(aliceRoom, 'constant-audio-input-level', trackSid)
        && !findAlert(bobRoom, 'constant-audio-output-level', trackSid),
      'constant-audio-input-level and constant-audio-output-level to be cleared', 25 * second);
    });

    it('constant-audio-input-level is raised in Firefox for its fake microphone, which sends a constant tone', async function() {
      if (!isFirefox) {
        // eslint-disable-next-line no-invalid-this
        this.skip();
      }
      // NOTE: Bob joins so that a Peer-to-Peer Room has a peer connection to read stats from.
      ({ aliceRoom, bobRoom, roomSid } = await setupAliceAndBob({
        aliceOptions: { audio: true, video: false },
        bobOptions: { tracks: [] }
      }));
      const trackSid = await getPublishedTrackSid(aliceRoom.localParticipant);
      await waitUntil(() => findAlert(aliceRoom, 'constant-audio-input-level', trackSid),
        'constant-audio-input-level to be raised', 30 * second);
      assert.strictEqual(findAlert(aliceRoom, 'constant-audio-input-level', trackSid).severity, 'warning');
    });
  });

  describe('turn-relay-in-use', () => {
    let aliceRoom;
    let bobRoom;
    let roomSid;

    afterEach(async () => {
      [aliceRoom, bobRoom].forEach(room => room && room.disconnect());
      if (roomSid) {
        await completeRoom(roomSid);
      }
      aliceRoom = bobRoom = roomSid = null;
    });

    it('is raised when media goes through a TURN server', async () => {
      // NOTE: Alice and Bob both connect, so that a Peer-to-Peer Room has a
      // media connection.
      ({ aliceRoom, bobRoom, roomSid } = await setupAliceAndBob({
        aliceOptions: { audio: true, fake: true, iceTransportPolicy: 'relay' },
        bobOptions: { tracks: [] }
      }));
      await waitUntil(() => !!findAlert(aliceRoom, 'turn-relay-in-use'), 'turn-relay-in-use to be raised', 30 * second);
      const alert = findAlert(aliceRoom, 'turn-relay-in-use');
      assert(['info', 'warning'].includes(alert.severity), `unexpected severity: ${alert.severity}`);
      assert.strictEqual(alert.participantSid, null);
    });
  });
});
