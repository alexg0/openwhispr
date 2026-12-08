// The on-demand voice sample run. The normal test run never matches run.voice.ts.
const base = require('../../jest.config');

module.exports = {
  ...base,
  rootDir: '../..',
  testMatch: ['<rootDir>/tools/voice-samples/run.voice.ts'],
};
