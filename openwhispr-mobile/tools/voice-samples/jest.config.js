// The on-demand voice sample run and its scorer's tests, which need Python 3. The normal test run
// matches neither .voice.ts file.
const base = require('../../jest.config');

module.exports = {
  ...base,
  rootDir: '../..',
  testMatch: ['<rootDir>/tools/voice-samples/*.voice.ts'],
};
