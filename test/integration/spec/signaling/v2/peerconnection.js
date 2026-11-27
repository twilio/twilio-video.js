'use strict';

const assert = require('assert');

const EncodingParametersImpl = require('../../../../../es5/encodingparameters');
const MediaTrackSender = require('../../../../../es5/media/track/sender');
const PeerConnectionV2 = require('../../../../../es5/signaling/v2/peerconnection');
const { isChrome } = require('../../../../lib/guessbrowser');
const firefoxReofferSdp = require('../../../../lib/firefoxreoffersdp');

function createCanvasVideoTrack() {
  const canvas = document.createElement('canvas');
  canvas.getContext('2d').fillRect(0, 0, 1, 1);
  return canvas.captureStream().getVideoTracks()[0];
}

function getMediaSectionForTrack(sdp, track) {
  return sdp.split(/\r\n(?=m=)/).find(section => section.includes(track.id));
}

(isChrome ? describe : describe.skip)('PeerConnectionV2', () => {
  describe('after answering a Firefox offer whose m= sections use different payload types for the same codec', () => {
    let pcv2;
    let tracks;
    let warnings;

    beforeEach(() => {
      warnings = [];
      pcv2 = new PeerConnectionV2('pc1', new EncodingParametersImpl({}, false), { audio: [], video: [] }, {
        eventObserver: { emit: (name, event) => warnings.push(event.payload) }
      });
    });

    afterEach(() => {
      pcv2.close();
      (tracks || []).forEach(track => track.stop());
    });

    // Chrome fails to create this offer because it runs out of dynamic payload types when it
    // offers its full codec list on every m= section. A Chrome release with fewer codecs might not run out,
    // and then this test passes without the fallback in PeerConnectionV2#_offer. The Firefox offer has two
    // video m= sections, so the third video track needs a new one.
    it('sends an offer with the added audio track and three video tracks', async () => {
      await pcv2.update({ id: 'pc1', description: { type: 'offer', revision: 1, sdp: firefoxReofferSdp } });

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      tracks = stream.getTracks().concat(createCanvasVideoTrack(), createCanvasVideoTrack());
      tracks.forEach(track => pcv2.addMediaTrackSender(new MediaTrackSender(track)));

      const descriptions = [];
      pcv2.on('description', ({ description }) => descriptions.push(description));
      await pcv2.offer().catch(error => {
        throw new Error(`${error.message}: ${JSON.stringify(warnings)}`);
      });

      assert.deepStrictEqual(descriptions.map(({ type, revision }) => ({ type, revision })), [{ type: 'offer', revision: 2 }]);
      tracks.forEach(track => {
        const section = getMediaSectionForTrack(descriptions[0].sdp, track);
        assert(section, `no m= section for the ${track.kind} track`);
        assert(/^a=sendrecv$/m.test(section), `${track.kind} m= section is not sendrecv`);
      });
    });
  });
});
