'use strict';

const DataTrackTransceiver = require('./transceiver');
const makeUUID = require('../util').makeUUID;

/**
 * A {@link DataTrackSender} represents a {@link DataTrackTransceiver} over
 * which data can be sent. Internally, it uses a collection of RTCDataChannels
 * to send data.
 * @extends DataTrackTransceiver
 */
class DataTrackSender extends DataTrackTransceiver {
  /**
   * Construct a {@link DataTrackSender}.
   * @param {?number} maxPacketLifeTime
   * @param {?number} maxRetransmits
   * @param {boolean} ordered
   */
  constructor(maxPacketLifeTime, maxRetransmtis, ordered) {
    super(makeUUID(), maxPacketLifeTime, maxRetransmtis, ordered);
    Object.defineProperties(this, {
      _clones: {
        value: new Set()
      },
      _dataChannels: {
        value: new Set()
      },
      _pendingDataChannels: {
        value: new Map()
      }
    });
  }

  /**
   * Add a cloned {@link DataTrackSender}.
   * @private
   * @returns {void}
   */
  _addClone(clone) {
    this._clones.add(clone);
  }

  /**
   * Remove a cloned {@link DataTrackSender}.
   * @returns {void}
   */
  removeClone(clone) {
    this._clones.delete(clone);
  }

  /**
   * Add an RTCDataChannel to the {@link DataTrackSender}.
   * @param {RTCDataChannel} dataChannel
   * @returns {this}
   */
  addDataChannel(dataChannel) {
    this._dataChannels.add(dataChannel);
    if (dataChannel.readyState === 'connecting' && !this._pendingDataChannels.has(dataChannel)) {
      this._queueUntilOpen(dataChannel);
    }
    return this;
  }

  /**
   * Hold messages for an RTCDataChannel that is still connecting, since
   * RTCDataChannel's send throws until it opens. They are sent when it opens,
   * and dropped if it closes or is removed first.
   * @private
   * @param {RTCDataChannel} dataChannel
   * @returns {void}
   */
  _queueUntilOpen(dataChannel) {
    const pendingDataChannels = this._pendingDataChannels;
    const queue = [];
    function stopQueueing() {
      dataChannel.removeEventListener('open', onOpen);
      dataChannel.removeEventListener('close', stopQueueing);
      pendingDataChannels.delete(dataChannel);
    }
    function onOpen() {
      stopQueueing();
      queue.forEach(data => sendOrIgnore(dataChannel, data));
    }
    dataChannel.addEventListener('open', onOpen);
    dataChannel.addEventListener('close', stopQueueing);
    pendingDataChannels.set(dataChannel, { queue, stopQueueing });
  }


  /**
   * Return a new {@link DataTrackSender}. Any message sent over this
   * {@link DataTrackSender} will also be sent over the clone. Whenever this
   * {@link DataTrackSender} is stopped, so to will the clone.
   * @returns {DataTrackSender}
   */
  clone() {
    const clone = new DataTrackSender(
      this.maxPacketLifeTime,
      this.maxRetransmits,
      this.ordered);
    this._addClone(clone);
    clone.once('stopped', () => this.removeClone(clone));
    return clone;
  }

  /**
   * Remove an RTCDataChannel from the {@link DataTrackSender}.
   * @param {RTCDataChannel} dataChannel
   * @returns {this}
   */
  removeDataChannel(dataChannel) {
    this._dataChannels.delete(dataChannel);
    const pending = this._pendingDataChannels.get(dataChannel);
    if (pending) {
      pending.stopQueueing();
    }
    return this;
  }

  /**
   * Send data over the {@link DataTrackSender}. Internally, this calls
   * <code>send</code> over each of the underlying RTCDataChannels. Data for an
   * RTCDataChannel that is still connecting is sent once it opens.
   * @param {string|Blob|ArrayBuffer|ArrayBufferView} data
   * @returns {this}
   */
  send(data) {
    this._dataChannels.forEach(dataChannel => {
      const pending = this._pendingDataChannels.get(dataChannel);
      if (pending) {
        pending.queue.push(copyBinaryData(data));
        return;
      }
      sendOrIgnore(dataChannel, data);
    });
    this._clones.forEach(clone => {
      try {
        clone.send(data);
      } catch (error) {
        // Do nothing.
      }
    });
    return this;
  }

  stop() {
    this._dataChannels.forEach(dataChannel => dataChannel.close());
    this._clones.forEach(clone => clone.stop());
    super.stop();
  }
}

// RTCDataChannel's send copies binary data when called, so a queued message
// keeps a copy too, in case the app reuses its buffer. A detached buffer can't
// be copied; it is queued as is and dropped when sent, like a direct send.
function copyBinaryData(data) {
  try {
    if (data instanceof ArrayBuffer) {
      return data.slice(0);
    }
    if (ArrayBuffer.isView(data)) {
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
    }
  } catch (error) {
    // Do nothing.
  }
  return data;
}

function sendOrIgnore(dataChannel, data) {
  try {
    dataChannel.send(data);
  } catch (error) {
    // Do nothing.
  }
}

module.exports = DataTrackSender;
