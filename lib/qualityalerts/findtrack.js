'use strict';

/**
 * Find a published LocalTrack by its trackSid.
 * @internal
 * @param {LocalParticipant} localParticipant
 * @param {Track.SID} trackSid
 * @returns {?{participantSid: Participant.SID, track: LocalTrack}}
 */
function findLocalTrack(localParticipant, trackSid) {
  const publication = localParticipant.tracks.get(trackSid);
  return publication && publication.track
    ? { participantSid: localParticipant.sid, track: publication.track }
    : null;
}

/**
 * Find a subscribed RemoteTrack by its trackSid.
 * @internal
 * @param {Map<Participant.SID, RemoteParticipant>} participants
 * @param {Track.SID} trackSid
 * @returns {?{participantSid: Participant.SID, track: RemoteTrack}}
 */
function findRemoteTrack(participants, trackSid) {
  for (const participant of participants.values()) {
    const publication = participant.tracks.get(trackSid);
    if (publication) {
      return publication.track
        ? { participantSid: participant.sid, track: publication.track }
        : null;
    }
  }
  return null;
}

module.exports = { findLocalTrack, findRemoteTrack };
