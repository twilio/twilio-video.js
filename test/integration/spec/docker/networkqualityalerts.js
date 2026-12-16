/* eslint-disable no-invalid-this */
'use strict';

const assert = require('assert');

const defaults = require('../../../lib/defaults');
const { createRoom, completeRoom } = require('../../../lib/rest');
const getToken = require('../../../lib/token');
const { participantsConnected, randomName, tracksPublished, tracksSubscribed, waitForMediaFlow, waitUntil } = require('../../../lib/util');

const DockerProxyClient = require('../../../../docker/dockerProxyClient');
const { connect } = require('../../../../es5');

const ONE_MINUTE = 60 * 1000;

describe('Call Quality Alerts: high-packet-loss, high-rtt and high-jitter', function() {
  this.timeout(5 * ONE_MINUTE);
  this.retries(2);
  const dockerAPI = new DockerProxyClient();
  let isRunningInsideDocker = false;
  let rooms = [];
  let sid;

  before(async () => {
    isRunningInsideDocker = await dockerAPI.isDocker();
  });

  beforeEach(function() {
    // NOTE: Participants in a Peer-to-Peer Room in the same container connect
    // over the loopback interface, which netem does not degrade.
    if (!isRunningInsideDocker || defaults.topology === 'peer-to-peer') {
      this.skip();
    }
  });

  afterEach(async () => {
    const [roomsToDisconnect, sidToComplete] = [rooms, sid];
    rooms = [];
    sid = null;
    // NOTE: Restore the network first, so that completing the Room is not
    // degraded. removeNetem does nothing when netem is not set, but needs the
    // DockerProxyServer, which only runs inside Docker.
    try {
      if (isRunningInsideDocker) {
        await dockerAPI.removeNetem();
      }
    } finally {
      roomsToDisconnect.forEach(room => room.disconnect());
      if (sidToComplete) {
        await completeRoom(sidToComplete);
      }
    }
  });

  async function connectParticipants(identities, options = {}) {
    sid = await createRoom(randomName(), defaults.topology);
    const connectedRooms = await Promise.all(identities.map(async identity => {
      const room = await connect(await getToken(identity), Object.assign({ audio: true, fake: true, name: sid }, defaults, options));
      rooms.push(room);
      return room;
    }));
    await Promise.all(connectedRooms.map(async room => {
      await tracksPublished(room.localParticipant, options.video ? 2 : 1);
      await waitForMediaFlow(room, true);
    }));
    return connectedRooms;
  }

  // NOTE: In Chrome, VP8 simulcast at 640x480 sends more than one layer, so the
  // alert is evaluated across the LocalVideoTrack's simulcast layers. Firefox
  // sends one layer at this size.
  const videoOptions = { preferredVideoCodecs: [{ codec: 'VP8', simulcast: true }], video: { width: 640, height: 480 } };

  // NOTE: netem delays and drops the packets that leave the container, so the
  // Media Server reports the impairment on each LocalTrack in its RTCP
  // Receiver Reports. Undoing a delay drops the packets netem has queued, and
  // jitter reorders packets, so other alerts can be raised too; each test only
  // checks its own alert.
  [
    ['high-rtt', 'audio', { delay: 400 }],
    ['high-packet-loss', 'audio', { loss: 20 }],
    ['high-jitter', 'audio', { delay: 100, jitter: 100 }],
    ['high-packet-loss', 'video', { loss: 20 }]
  ].forEach(([alertType, kind, netem]) => {
    it(`${alertType} is raised on a Local${kind === 'audio' ? 'Audio' : 'Video'}Track while the network is degraded, and cleared when it recovers`, async () => {
      const [room] = await connectParticipants(['Alice'], kind === 'video' ? videoOptions : {});
      const [{ trackSid }] = [...room.localParticipant[`${kind}Tracks`].values()];
      const findAlert = () => room.qualityAlerts.find(alert => alert.alertType === alertType && alert.trackSid === trackSid);
      assert(!findAlert());

      await dockerAPI.addNetem(netem);
      await waitUntil(() => !!findAlert(), `${alertType} to be raised: ${sid}`, ONE_MINUTE);
      const alert = findAlert();
      assert.deepStrictEqual(
        { participantSid: alert.participantSid, severity: alert.severity, trackSid: alert.trackSid, trackType: alert.trackType },
        { participantSid: room.localParticipant.sid, severity: 'warning', trackSid, trackType: kind });

      await dockerAPI.removeNetem();
      await waitUntil(() => !findAlert(), `${alertType} to be cleared: ${sid}`, ONE_MINUTE);
    });
  });

  it('high-packet-loss is raised on a RemoteAudioTrack that arrives with packets missing', async () => {
    const [aliceRoom, bobRoom] = await connectParticipants(['Alice', 'Bob']);
    const [{ trackSid }] = [...aliceRoom.localParticipant.audioTracks.values()];
    await participantsConnected(bobRoom, 1);
    await tracksSubscribed(bobRoom.participants.get(aliceRoom.localParticipant.sid), 1);
    const findAlert = () => bobRoom.qualityAlerts.find(alert => alert.alertType === 'high-packet-loss' && alert.trackSid === trackSid);
    assert(!findAlert());

    await dockerAPI.addNetem({ loss: 20 });
    await waitUntil(() => !!findAlert(), `high-packet-loss to be raised on Alice's track: ${sid}`, ONE_MINUTE);
    const { participantSid, severity, trackType } = findAlert();
    assert.deepStrictEqual(
      { participantSid, severity, trackType },
      { participantSid: aliceRoom.localParticipant.sid, severity: 'warning', trackType: 'audio' });

    await dockerAPI.removeNetem();
    await waitUntil(() => !findAlert(), `high-packet-loss to be cleared on Alice's track: ${sid}`, ONE_MINUTE);
  });
});
