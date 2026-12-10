'use strict';

const assert = require('assert');

const { findLocalTrack, findRemoteTrack } = require('../../../../lib/qualityalerts/findtrack');

describe('findtrack', () => {
  const localTrack = {};
  const remoteTrack = {};
  const localParticipant = { sid: 'PA1', tracks: new Map([['MT1', { track: localTrack }], ['MT2', { track: null }]]) };
  const participants = new Map([
    ['PA2', { sid: 'PA2', tracks: new Map([['MT3', { track: null }]]) }],
    ['PA3', { sid: 'PA3', tracks: new Map([['MT4', { track: remoteTrack }]]) }]
  ]);

  describe('findLocalTrack', () => {
    it('returns the LocalParticipant\'s sid and the published LocalTrack', () => {
      assert.deepStrictEqual(findLocalTrack(localParticipant, 'MT1'), { participantSid: 'PA1', track: localTrack });
    });

    it('returns null for a publication without a Track or an unknown trackSid', () => {
      assert.strictEqual(findLocalTrack(localParticipant, 'MT2'), null);
      assert.strictEqual(findLocalTrack(localParticipant, 'MT5'), null);
    });
  });

  describe('findRemoteTrack', () => {
    it('returns the RemoteParticipant\'s sid and the subscribed RemoteTrack', () => {
      assert.deepStrictEqual(findRemoteTrack(participants, 'MT4'), { participantSid: 'PA3', track: remoteTrack });
    });

    it('returns null for an unsubscribed publication or an unknown trackSid', () => {
      assert.strictEqual(findRemoteTrack(participants, 'MT3'), null);
      assert.strictEqual(findRemoteTrack(participants, 'MT5'), null);
    });
  });
});
