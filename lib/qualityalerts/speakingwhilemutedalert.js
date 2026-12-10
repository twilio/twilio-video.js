'use strict';

const { _AudioContext: NativeAudioContext } = require('../webaudio/audiocontext');
const Hysteresis = require('./hysteresis');
const { SPEAKING_WHILE_MUTED } = require('./constants');

const ALERT_TYPE = 'speaking-while-muted';
const SAMPLE_INTERVAL_MS = 1000;

// NOTE: At 48 kHz, this is about the last 0.68 s of audio in each sample.
const FFT_SIZE = 32768;

/**
 * SpeakingWhileMutedAlert raises speaking-while-muted while the LocalParticipant
 * publishes at least one LocalAudioTrack, all of them are disabled, and speech
 * is detected on the microphone. A disabled MediaStreamTrack delivers silence,
 * so it reads an enabled clone of the LocalAudioTrack's MediaStreamTrack,
 * which is stopped as soon as it is no longer needed. It reads nothing while
 * any published LocalAudioTrack is enabled.
 * @internal
 */
class SpeakingWhileMutedAlert {
  /**
   * @param {QualityAlertManager} qualityAlertManager
   * @param {LocalParticipant} localParticipant
   * @param {object} [options]
   * @param {function} [options.AudioContext]
   * @param {function} [options.MediaStream]
   */
  constructor(qualityAlertManager, localParticipant, options = {}) {
    this._manager = qualityAlertManager;
    this._localParticipant = localParticipant;
    this._AudioContext = 'AudioContext' in options ? options.AudioContext : NativeAudioContext;
    this._MediaStream = options.MediaStream || (typeof MediaStream !== 'undefined' ? MediaStream : null);
    this._hysteresis = new Hysteresis(SPEAKING_WHILE_MUTED);
    this._monitor = null;
    this._update = () => this._evaluateTracks();

    this._events = ['trackPublished', 'trackDisabled', 'trackEnabled', 'trackStarted', 'trackStopped', 'reconnected'];
    this._events.forEach(event => localParticipant.on(event, this._update));
    localParticipant._signaling.on('trackRemoved', this._update);
    this._update();
  }

  /**
   * Stop reading the microphone, without clearing the alert.
   */
  stop() {
    this._events.forEach(event => this._localParticipant.removeListener(event, this._update));
    this._localParticipant._signaling.removeListener('trackRemoved', this._update);
    this._stopMonitor();
  }

  /**
   * @private
   */
  _evaluateTracks() {
    // NOTE: "trackRemoved" is emitted before the LocalAudioTrackPublication is
    // removed from audioTracks, so leave out a LocalAudioTrack that is no
    // longer published. A stopped LocalAudioTrack sends nothing, so leave it
    // out too.
    const tracks = Array.from(this._localParticipant.audioTracks.values())
      .map(({ track }) => track)
      .filter(track => this._localParticipant._tracks.has(track.id) && !track.isStopped);
    const track = tracks.length > 0 && tracks.every(track => !track.isEnabled)
      ? tracks[0]
      : null;

    if (this._monitor && this._monitor.track === track && this._monitor.mediaStreamTrack === track.mediaStreamTrack) {
      return;
    }
    this._stopMonitor();
    this._hysteresis.reset();
    if (track) {
      this._startMonitor(track);
    }
    // NOTE: Clear last, because the application may disable or enable a
    // LocalAudioTrack when it is notified, which evaluates the tracks again.
    this._manager.clear(ALERT_TYPE, this._localParticipant.sid);
  }

  /**
   * @private
   * @param {LocalAudioTrack} track
   */
  _startMonitor(track) {
    if (!this._AudioContext || !this._MediaStream) {
      return;
    }
    // NOTE: Use a new AudioContext each time, created in the user gesture that
    // usually disables the LocalAudioTrack, and not the shared one, so that it
    // being suspended does not affect the rest of the SDK.
    let audioContext;
    try {
      audioContext = new this._AudioContext();
    } catch {
      return;
    }

    // NOTE: With noise cancellation, the MediaStreamTrack is the processed one,
    // so read what the other Participants would hear.
    let clone;
    let source;
    let analyser;
    let samples;
    try {
      clone = track.mediaStreamTrack.clone();
      clone.enabled = true;
      source = audioContext.createMediaStreamSource(new this._MediaStream([clone]));
      analyser = audioContext.createAnalyser();
      analyser.fftSize = FFT_SIZE;
      source.connect(analyser);
      samples = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(samples);
    } catch {
      // NOTE: Do not throw from the application's LocalAudioTrack#disable.
      if (clone) {
        clone.stop();
      }
      audioContext.close().catch(() => {});
      return;
    }

    // NOTE: An AudioContext created without a user gesture, as when a
    // LocalAudioTrack is published already disabled, starts suspended and
    // reads only silence until it is resumed after the user interacts with
    // the page, so resume it at each sample until it is running.
    const resume = () => audioContext.resume().catch(() => {});
    if (audioContext.state !== 'running') {
      resume();
    }

    const interval = setInterval(() => {
      // NOTE: Stopping the MediaStreamTrack directly emits no event, so check
      // here, so that the clone does not keep the microphone open.
      if (track.isStopped) {
        this._evaluateTracks();
        return;
      }
      // NOTE: An AudioContext that is not running returns the last audio it
      // read, so count it as a sample without speech.
      let level = 0;
      if (audioContext.state === 'running') {
        analyser.getFloatTimeDomainData(samples);
        // NOTE: The level is the RMS amplitude, scaled from 0 to 32767 like
        // LocalAudioTrackStats' audioLevel, so that a short sound such as a
        // keystroke does not count as speech.
        level = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length) * 32767;
      } else {
        resume();
      }
      if (this._hysteresis.update(level > SPEAKING_WHILE_MUTED.threshold)) {
        this._manager.raise({ alertType: ALERT_TYPE, severity: 'warning', participantSid: this._localParticipant.sid });
      } else {
        this._manager.clear(ALERT_TYPE, this._localParticipant.sid);
      }
    }, SAMPLE_INTERVAL_MS);

    this._monitor = {
      track,
      mediaStreamTrack: track.mediaStreamTrack,
      stop: () => {
        clearInterval(interval);
        source.disconnect();
        clone.stop();
        audioContext.close().catch(() => {});
      }
    };
  }

  /**
   * @private
   */
  _stopMonitor() {
    if (this._monitor) {
      this._monitor.stop();
      this._monitor = null;
    }
  }
}

module.exports = SpeakingWhileMutedAlert;
