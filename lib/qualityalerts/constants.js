'use strict';

// NOTE: These are the starting points from the Call Quality Alerts blueprint's
// Threshold Summary, to be validated during Private Beta. They are not part of
// the API contract.

module.exports.HIGH_PACKET_LOSS = { threshold: 0.05, raiseAfter: 3, clearAfter: 5 };
module.exports.HIGH_RTT_MS = { threshold: 300, raiseAfter: 3, clearAfter: 5 };
module.exports.HIGH_JITTER_MS = { threshold: 30, raiseAfter: 3, clearAfter: 5 };
module.exports.SPEAKING_WHILE_MUTED = { threshold: 1000, raiseAfter: 3, clearAfter: 3 };
// NOTE: A constant audio level's threshold is the largest change from one
// sample to the next, as a fraction of the larger of the two levels.
module.exports.CONSTANT_AUDIO_INPUT_LEVEL = { threshold: 0.01, raiseAfter: 10, clearAfter: 5 };
module.exports.CONSTANT_AUDIO_OUTPUT_LEVEL = { threshold: 0.01, raiseAfter: 10, clearAfter: 5 };
module.exports.CONNECTION_SLOW_MS = 10000;
module.exports.CONNECTION_SLOW_ERROR_MS = 30000;
