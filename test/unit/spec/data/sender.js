'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const sinon = require('sinon');

const DataTrackSender = require('../../../../lib/data/sender');
const { makeUUID } = require('../../../../lib/util');

describe('DataTrackSender', () => {
  let dataTrackSender;
  let maxPacketLifeTime;
  let maxRetransmits;
  let ordered;

  beforeEach(() => {
    maxPacketLifeTime = Math.floor(Math.random() * 1000);
    maxRetransmits = Math.floor(Math.random() * 1000);
    ordered = Math.random() > 0.5;
    dataTrackSender = new DataTrackSender(maxPacketLifeTime, maxRetransmits, ordered);
  });

  describe('constructor', () => {
    it('sets .id to a random ID', () => {
      assert.notEqual(dataTrackSender.id, (new DataTrackSender(null, null, true)).id);
    });

    it('sets .kind to "data"', () => {
      assert.equal(dataTrackSender.kind, 'data');
    });

    it('sets .maxPacketLifeTime to whatever value was passed in', () => {
      assert.equal(dataTrackSender.maxPacketLifeTime, maxPacketLifeTime);
    });

    it('sets .maxRetransmits to whatever value was passed in', () => {
      assert.equal(dataTrackSender.maxRetransmits, maxRetransmits);
    });

    it('sets .ordered to whatever value was passed in', () => {
      assert.equal(dataTrackSender.ordered, ordered);
    });
  });

  describe('#addDataChannel, called with an RTCDataChannel that has', () => {
    let dataChannel;

    beforeEach(() => {
      dataChannel = makeDataChannel();
    });

    describe('never been added', () => {
      it('returns the DataTrackSender', () => {
        assert.equal(dataTrackSender.addDataChannel(dataChannel), dataTrackSender);
      });
    });

    describe('already been added', () => {
      beforeEach(() => {
        dataTrackSender.addDataChannel(dataChannel);
      });

      it('returns the DataTrackSender', () => {
        assert.equal(dataTrackSender.addDataChannel(dataChannel), dataTrackSender);
      });
    });

    describe('been removed', () => {
      beforeEach(() => {
        dataTrackSender.removeDataChannel(dataChannel);
      });

      it('returns the DataTrackSender', () => {
        assert.equal(dataTrackSender.addDataChannel(dataChannel), dataTrackSender);
      });
    });
  });

  describe('#removeDataChannel, called with an RTCDataChannel that has', () => {
    let dataChannel;

    beforeEach(() => {
      dataChannel = makeDataChannel();
    });

    describe('never been added', () => {
      it('returns the DataTrackSender', () => {
        assert.equal(dataTrackSender.removeDataChannel(dataChannel), dataTrackSender);
      });
    });

    describe('been added', () => {
      beforeEach(() => {
        dataTrackSender.addDataChannel(dataChannel);
      });

      it('returns the DataTrackSender', () => {
        assert.equal(dataTrackSender.removeDataChannel(dataChannel), dataTrackSender);
      });
    });

    describe('been removed', () => {
      beforeEach(() => {
        dataTrackSender.addDataChannel(dataChannel);
        dataTrackSender.removeDataChannel(dataChannel);
      });

      it('returns the DataTrackSender', () => {
        assert.equal(dataTrackSender.removeDataChannel(dataChannel), dataTrackSender);
      });
    });
  });

  describe('#send', () => {
    let data;
    let dataChannel1;
    let dataChannel2;
    let dataChannel3;

    beforeEach(() => {
      data = makeUUID();
      dataChannel1 = makeDataChannel();
      dataChannel2 = makeDataChannel();
      dataChannel3 = makeDataChannel();
      dataTrackSender.addDataChannel(dataChannel1);
      dataTrackSender.addDataChannel(dataChannel2);
      dataTrackSender.addDataChannel(dataChannel3);
    });

    it('calls send on the added RTCDataChannels', () => {
      dataTrackSender.send(data);
      [dataChannel1, dataChannel2, dataChannel3].forEach(dataChannel => {
        sinon.assert.calledOnce(dataChannel.send);
        sinon.assert.calledWith(dataChannel.send, data);
      });
    });

    describe('calls send on the added RTCDataChannels, and, if any of those calls to send throws', () => {
      it('continues calling send on the remaining RTCDataChannels', () => {
        dataChannel1.send = sinon.spy(() => { throw new Error(); });
        dataTrackSender.send(data);
        [dataChannel1, dataChannel2, dataChannel3].forEach(dataChannel => {
          sinon.assert.calledOnce(dataChannel.send);
          sinon.assert.calledWith(dataChannel.send, data);
        });
      });
    });

    it('does not call send on removed RTCDataChannels', () => {
      dataTrackSender.removeDataChannel(dataChannel1);
      dataTrackSender.send(data);
      sinon.assert.notCalled(dataChannel1.send);
      [dataChannel2, dataChannel3].forEach(dataChannel => {
        sinon.assert.calledOnce(dataChannel.send);
        sinon.assert.calledWith(dataChannel.send, data);
      });
    });

    describe('with an RTCDataChannel that is still connecting', () => {
      let dataChannel;

      beforeEach(() => {
        dataChannel = makeConnectingDataChannel();
        dataTrackSender.addDataChannel(dataChannel);
      });

      it('sends the messages once the RTCDataChannel opens, in order, before later messages', () => {
        dataTrackSender.send('one');
        dataTrackSender.send('two');
        dataChannel.open();
        dataTrackSender.send('three');
        assert.deepEqual(dataChannel.delivered, ['one', 'two', 'three']);
      });

      it('does not send the messages if the RTCDataChannel is removed before it opens', () => {
        dataTrackSender.send('one');
        dataTrackSender.removeDataChannel(dataChannel);
        dataChannel.open();
        assert.deepEqual(dataChannel.delivered, []);
      });

      it('removes its listeners if the RTCDataChannel closes before it opens', () => {
        dataTrackSender.send('one');
        dataChannel.close();
        assert.equal(dataChannel.listenerCount(), 0);
      });

      it('sends the bytes a reused buffer held when send was called', () => {
        const buffer = new Uint8Array(1);
        buffer[0] = 1;
        dataTrackSender.send(buffer);
        buffer[0] = 2;
        dataTrackSender.send(buffer);
        dataChannel.open();
        assert.deepEqual(dataChannel.delivered.map(data => Array.from(new Uint8Array(data))), [[1], [2]]);
      });

      it('does not throw when sent a detached ArrayBuffer', () => {
        const buffer = new ArrayBuffer(1);
        structuredClone(buffer, { transfer: [buffer] });
        assert.doesNotThrow(() => dataTrackSender.send(buffer));
      });
    });
  });
});

function makeDataChannel() {
  return {
    send: sinon.spy(() => {})
  };
}

// Like an RTCDataChannel, send() throws unless the channel is open.
function makeConnectingDataChannel() {
  const events = new EventEmitter();
  const dataChannel = {
    delivered: [],
    readyState: 'connecting',
    addEventListener: (type, listener) => events.on(type, listener),
    removeEventListener: (type, listener) => events.off(type, listener),
    listenerCount: () => events.eventNames().reduce((sum, type) => sum + events.listenerCount(type), 0),
    open() {
      dataChannel.readyState = 'open';
      events.emit('open');
    },
    close() {
      dataChannel.readyState = 'closed';
      events.emit('close');
    },
    send(data) {
      if (dataChannel.readyState !== 'open') {
        throw new Error('InvalidStateError');
      }
      dataChannel.delivered.push(data);
    }
  };
  return dataChannel;
}
