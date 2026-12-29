'use strict'

/** Is `time`, set at most `longest` ms ahead, over? Also when the clock was set back since. */
const isDue = (time, now, longest) => now >= time || time - now > longest

module.exports = { isDue }
