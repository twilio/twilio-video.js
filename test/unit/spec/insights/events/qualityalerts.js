'use strict';

const sinon = require('sinon');

const QualityAlertEvents = require('../../../../../lib/insights/events/qualityalerts');

const ROOM_ALERT = Object.freeze({ alertType: 'connection-slow', severity: 'warning', timestamp: 't1', participantSid: null, trackSid: null, trackType: null });
const LOCAL_ALERT = Object.freeze({ alertType: 'local-audio-track-stopped', severity: 'error', timestamp: 't2', participantSid: 'PA1', trackSid: 'MT1', trackType: 'audio' });
const TRACK_ALERT = Object.freeze({ alertType: 'high-rtt', severity: 'warning', timestamp: 't3', participantSid: 'PA1', trackSid: 'MT2', trackType: 'video' });
const INFO_ALERT = Object.freeze({ alertType: 'turn-relay-in-use', severity: 'info', timestamp: 't4', participantSid: null, trackSid: null, trackType: null });

describe('QualityAlertEvents', () => {
  let telemetry;
  let events;

  beforeEach(() => {
    telemetry = { error: sinon.spy(), info: sinon.spy(), warning: sinon.spy() };
    events = new QualityAlertEvents(telemetry);
  });

  describe('changed', () => {
    it('publishes a raised alert at the level of its severity', () => {
      events.changed([ROOM_ALERT, LOCAL_ALERT, INFO_ALERT], []);

      sinon.assert.calledWithExactly(telemetry.warning, {
        group: 'quality-warning-raised',
        name: 'quality-warning',
        payload: { alertType: 'connection-slow' }
      });
      sinon.assert.calledWithExactly(telemetry.error, {
        group: 'quality-warning-raised',
        name: 'quality-warning',
        payload: { alertType: 'local-audio-track-stopped', participantSid: 'PA1', trackSid: 'MT1', trackType: 'audio' }
      });
      sinon.assert.calledWithExactly(telemetry.info, {
        group: 'quality-warning-raised',
        name: 'quality-warning',
        payload: { alertType: 'turn-relay-in-use' }
      });
      sinon.assert.callCount(telemetry.warning, 1);
      sinon.assert.callCount(telemetry.error, 1);
      sinon.assert.callCount(telemetry.info, 1);
    });

    it('publishes a cleared alert as info', () => {
      events.changed([ROOM_ALERT], [ROOM_ALERT, LOCAL_ALERT]);

      sinon.assert.notCalled(telemetry.warning);
      sinon.assert.notCalled(telemetry.error);
      sinon.assert.calledOnce(telemetry.info);
      sinon.assert.calledWithExactly(telemetry.info, {
        group: 'quality-warning-cleared',
        name: 'quality-warning',
        payload: { alertType: 'local-audio-track-stopped', participantSid: 'PA1', trackSid: 'MT1', trackType: 'audio' }
      });
    });

    it('publishes a severity change as another raised event', () => {
      events.changed([Object.assign({}, ROOM_ALERT, { severity: 'error' })], [ROOM_ALERT]);

      sinon.assert.notCalled(telemetry.info);
      sinon.assert.notCalled(telemetry.warning);
      sinon.assert.calledOnce(telemetry.error);
      sinon.assert.calledWith(telemetry.error, sinon.match({ group: 'quality-warning-raised', payload: { alertType: 'connection-slow' } }));
    });

    it('tells apart alerts of the same type for different Tracks', () => {
      events.changed([Object.assign({}, TRACK_ALERT, { trackSid: 'MT3' })], [TRACK_ALERT]);

      sinon.assert.calledWith(telemetry.warning, sinon.match({ group: 'quality-warning-raised', payload: sinon.match({ trackSid: 'MT3' }) }));
      sinon.assert.calledWith(telemetry.info, sinon.match({ group: 'quality-warning-cleared', payload: sinon.match({ trackSid: 'MT2' }) }));
    });

    it('publishes nothing for alerts that did not change', () => {
      events.changed([ROOM_ALERT, TRACK_ALERT], [TRACK_ALERT, ROOM_ALERT]);

      sinon.assert.notCalled(telemetry.error);
      sinon.assert.notCalled(telemetry.info);
      sinon.assert.notCalled(telemetry.warning);
    });
  });
});
