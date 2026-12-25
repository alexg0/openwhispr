#!/usr/bin/env node
// One iOS simulator per home folder, driven for validation: taps, typing, accessibility reads and
// screenshots through AXe (https://github.com/cameroncooke/AXe, GPL-3.0), which this script
// downloads at a pinned version and checks against its SHA-256. AXe is never committed or shipped.
// It can also stand in for the microphone and a provider, so a dictation runs on disposable
// speech without the Mac's microphone or an account. Run `node scripts/simulator.mjs help` for the commands.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { startStandInProvider } from './simulator-provider.mjs';

const AXE_VERSION = '2.3.0';
const AXE_URL = `https://github.com/cameroncooke/AXe/releases/download/v${AXE_VERSION}/AXe-macOS-v${AXE_VERSION}-universal.tar.gz`;
const AXE_SHA256 = '30ce35792b98bf65374383ff68c764a55241402b4948f8bf660b156ddcb0357a';

const DEVICE_NAME = 'OpenWhispr validation';
const DEFAULT_DEVICE_TYPE = 'iPhone 17';
const DEFAULT_BOOT_TIMEOUT_S = 600;
const SETTINGS_APP = 'com.apple.Preferences';
const BROKER_EXIT_TIMEOUT_S = 180;
// The development build, which the recipe in CONTRIBUTING.md installs.
const DEFAULT_APP = 'com.gizmolabs.openwhispr.dev';
// Read by modules/app-group-storage/ios/SimulatedMicrophone.swift from the app's Library folder.
const STAGED_SPEECH = join('Library', 'simulated-microphone.wav');
const DEFAULT_PROVIDER_PORT = 8790;
const DEFAULT_TRANSCRIPT = 'This is a simulated dictation for testing.';

const USAGE = `Usage: node scripts/simulator.mjs <command> [options]

Keeps one iOS simulator in a home folder: OPENWHISPR_SIMULATOR_HOME, or a folder for this
checkout under the system temporary folder. The simulator lives in the home's own device set,
so Xcode and Simulator do not list it, and \`booted\` there reaches only this simulator.

Commands:
  up [--device-type <name>] [--runtime <name or identifier>] [--boot-timeout <seconds>]
      Create the home's simulator if it has none, boot it and wait until it is ready.
      Prints its UDID. Defaults: ${DEFAULT_DEVICE_TYPE}, the newest iOS runtime, ${DEFAULT_BOOT_TIMEOUT_S} s.
  axe <AXe command> [arguments]
      Run AXe on the simulator, for example \`axe tap --label Open\`, \`axe type 'Hello'\`,
      \`axe describe-ui\` or \`axe screenshot --output screen.png\`. --udid is added.
  simctl <subcommand> [arguments]
      Run \`xcrun simctl\` on the home's device set; name the simulator \`booted\`.
  check [--screenshot <png>]
      Open Settings, type into its search field with the hardware keyboard and the on-screen
      keys, read the field back from the accessibility tree and save a screenshot.
  speech <text> [--voice <name>] [--app <bundle identifier>]
  speech --file <audio file> [--app <bundle identifier>]
  speech --clear [--app <bundle identifier>]
      Stage disposable speech as the app's microphone: macOS \`say\` speaks the text, or the
      file is converted, to a 16 kHz mono WAV in the app's Library folder. A Simulator build
      then plays it at the start of each take in place of the Mac's microphone, and neither
      the app nor the simulator starts the Mac's input. Stage speech before the app opens its
      microphone; a microphone already open keeps using the input it opened with until it
      closes. --clear removes the staged speech.
      Default app: ${DEFAULT_APP}.
  provider [--port <number>] [--transcript <text>] [--reply <text>] [--log <file>]
           [--audio-dir <folder>]
      Run a stand-in OpenAI-compatible provider on 127.0.0.1 until stopped. In the app's AI
      Models settings, give Dictation (and Text Cleanup, for cleanup requests) the Custom
      provider with the printed address and model \`stand-in\`: transcriptions return
      --transcript, chat requests return --reply (the transcript when unset), and each request
      is appended as one JSON line to --log, its uploaded audio kept in --audio-dir.
      Keys are never recorded, only whether one was sent. Defaults: port ${DEFAULT_PROVIDER_PORT},
      log provider-requests.jsonl in the home folder.
  udid
      Print the simulator's UDID.
  down
      Shut down and delete every simulator in the home's device set, then wait for AXe's
      input service to stop.
`;

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const home = process.env.OPENWHISPR_SIMULATOR_HOME
  ? resolve(process.env.OPENWHISPR_SIMULATOR_HOME)
  : join(
      tmpdir(),
      `openwhispr-simulator-${createHash('sha256').update(mobileRoot).digest('hex').slice(0, 12)}`,
    );
const deviceSet = join(home, 'devices');
const axeDir = join(home, `axe-${AXE_VERSION}`);
const axeBin = join(axeDir, 'axe');

class Failure extends Error {}

function fail(message) {
  throw new Failure(message);
}

function run(command, args, { capture = false, allowFail = false, timeoutMs, env } = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    timeout: timeoutMs,
    env: env ? { ...process.env, ...env } : process.env,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error?.code === 'ETIMEDOUT') {
    return { ...result, timedOut: true };
  }
  if (result.error) {
    fail(`${command} could not start: ${result.error.message}`);
  }
  if (result.status !== 0 && !allowFail) {
    const detail = capture ? `: ${(result.stderr || result.stdout).trim()}` : '';
    fail(`${command} ${args.slice(0, 3).join(' ')} exited with ${result.status}${detail}`);
  }
  return result;
}

function simctl(args, options) {
  return run('xcrun', ['simctl', '--set', deviceSet, ...args], options);
}

function readJson(args) {
  return JSON.parse(simctl(args, { capture: true }).stdout);
}

function devices() {
  if (!existsSync(deviceSet)) {
    return [];
  }
  return Object.values(readJson(['list', 'devices', '-j']).devices).flat();
}

function theDevice() {
  const list = devices();
  if (list.length === 0) {
    fail(`${deviceSet} holds no simulator yet; run up first.`);
  }
  if (list.length > 1) {
    fail(`${deviceSet} holds ${list.length} simulators; run down, then up.`);
  }
  return list[0];
}

function bootedDevice() {
  const device = theDevice();
  if (device.state !== 'Booted') {
    fail(`The simulator ${device.udid} is ${device.state}; run up first.`);
  }
  return device;
}

function versionKey(version) {
  return version.split('.').map(Number);
}

function compareVersions(a, b) {
  const [left, right] = [versionKey(a), versionKey(b)];
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}

function pickRuntime(wanted) {
  const runtimes = readJson(['list', 'runtimes', '-j']).runtimes.filter(
    (runtime) => runtime.platform === 'iOS' && runtime.isAvailable,
  );
  if (wanted) {
    const match = runtimes.find((runtime) =>
      [runtime.identifier, runtime.name, runtime.version].includes(wanted),
    );
    if (!match) {
      fail(
        `No available iOS runtime is called ${wanted}; installed: ${runtimes.map((runtime) => runtime.name).join(', ') || 'none'}.`,
      );
    }
    return match;
  }
  const newest = runtimes.sort((a, b) => compareVersions(b.version, a.version))[0];
  if (!newest) {
    fail('Xcode has no iOS simulator runtime installed (Xcode > Settings > Components).');
  }
  return newest;
}

function pickDeviceType(wanted, runtime) {
  const types = runtime.supportedDeviceTypes ?? readJson(['list', 'devicetypes', '-j']).devicetypes;
  const match = types.find((type) => type.name === wanted || type.identifier === wanted);
  if (!match) {
    fail(
      `${runtime.name} has no device type called ${wanted}; try one of: ${types.map((type) => type.name).join(', ')}.`,
    );
  }
  return match;
}

async function ensureAxe() {
  if (existsSync(axeBin)) {
    return;
  }
  mkdirSync(home, { recursive: true });
  const response = await fetch(AXE_URL);
  if (!response.ok) {
    fail(`Downloading AXe ${AXE_VERSION} failed with HTTP ${response.status}.`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== AXE_SHA256) {
    fail(
      `The AXe ${AXE_VERSION} download has SHA-256 ${digest}, not ${AXE_SHA256}; nothing was unpacked.`,
    );
  }
  // Unpacking into a side folder and renaming it whole keeps an interrupted unpack from
  // passing the existsSync check above on the next run.
  const archive = join(home, `axe-${AXE_VERSION}.tar.gz`);
  const partial = `${axeDir}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial);
  writeFileSync(archive, bytes);
  try {
    run('tar', ['-xzf', archive, '-C', partial]);
  } finally {
    rmSync(archive, { force: true });
  }
  renameSync(partial, axeDir);
}

function axe(args, options = {}) {
  const { udid } = bootedDevice();
  return run(axeBin, [...args, '--udid', udid], {
    ...options,
    // AXe reads the device set from here; without it, it looks only in Xcode's default set.
    env: { AXE_DEVICE_SET_PATH: deviceSet },
  });
}

function parseOptions(args, names) {
  const options = {};
  for (let i = 0; i < args.length; i += 1) {
    const name = args[i].replace(/^--/, '');
    if (!args[i].startsWith('--') || !names.includes(name) || args[i + 1] === undefined) {
      fail(`Unexpected argument ${args[i]}.\n\n${USAGE}`);
    }
    options[name] = args[i + 1];
    i += 1;
  }
  return options;
}

async function up(args) {
  const options = parseOptions(args, ['device-type', 'runtime', 'boot-timeout']);
  const bootTimeoutS = Number(options['boot-timeout'] ?? DEFAULT_BOOT_TIMEOUT_S);
  if (!Number.isFinite(bootTimeoutS) || bootTimeoutS <= 0) {
    fail(`--boot-timeout takes a number of seconds, not ${options['boot-timeout']}.`);
  }
  await ensureAxe();
  mkdirSync(deviceSet, { recursive: true });
  let device = devices().length > 0 ? theDevice() : undefined;
  if (!device) {
    const runtime = pickRuntime(options.runtime);
    const type = pickDeviceType(options['device-type'] ?? DEFAULT_DEVICE_TYPE, runtime);
    const udid = simctl(['create', DEVICE_NAME, type.identifier, runtime.identifier], {
      capture: true,
    }).stdout.trim();
    device = { udid, state: 'Shutdown' };
  }
  const boot = simctl(['bootstatus', device.udid, '-b'], {
    capture: true,
    allowFail: true,
    timeoutMs: bootTimeoutS * 1000,
  });
  if (boot.timedOut) {
    fail(
      `The simulator ${device.udid} did not finish booting in ${bootTimeoutS} s. A first boot waits ` +
        'for macOS to check the simulator’s processes, and an authorization prompt left open on this ' +
        'Mac has held that before. Close any such prompt and run up again, or run down to delete it.',
    );
  }
  if (boot.status !== 0) {
    fail(`The simulator ${device.udid} did not boot: ${(boot.stderr || boot.stdout).trim()}`);
  }
  // The first keyboard on a new simulator opens a one-time swipe-typing tip over its keys.
  simctl(
    [
      'spawn',
      device.udid,
      'defaults',
      'write',
      'com.apple.keyboard.preferences',
      'DidShowContinuousPathIntroduction',
      '-bool',
      'true',
    ],
    { capture: true, allowFail: true },
  );
  console.log(device.udid);
}

function findSearchField(node) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findSearchField(child);
      if (found) {
        return found;
      }
    }
    return undefined;
  }
  if (node.type === 'TextField' && node.role_description === 'search text field') {
    return node;
  }
  return findSearchField(node.children ?? []);
}

function check(args) {
  const options = parseOptions(args, ['screenshot']);
  const screenshot = resolve(options.screenshot ?? join(home, 'check.png'));
  const { udid } = bootedDevice();
  simctl(['terminate', udid, SETTINGS_APP], { capture: true, allowFail: true });
  simctl(['launch', udid, SETTINGS_APP], { capture: true });
  axe(['tap', '--value', 'Search', '--element-type', 'TextField', '--wait-timeout', '15'], {
    capture: true,
  });
  axe(['type', 'Keyboa'], { capture: true });
  axe(['tap', '--label', 'r', '--element-type', 'Button', '--wait-timeout', '5'], {
    capture: true,
  });
  axe(['tap', '--label', 'd', '--element-type', 'Button', '--wait-timeout', '5'], {
    capture: true,
  });
  const field = findSearchField(
    JSON.parse(axe(['describe-ui', '--minimal-keys'], { capture: true }).stdout),
  );
  if (field?.AXValue !== 'Keyboard') {
    fail(
      `Settings' search field reads ${JSON.stringify(field?.AXValue ?? null)} after typing Keyboa and tapping r and d, not "Keyboard".`,
    );
  }
  axe(['screenshot', '--output', screenshot], { capture: true });
  console.log(
    `Typed Keyboa, tapped the r and d keys and read "Keyboard" back from Settings' search field on ${udid}.`,
  );
  console.log(`Screenshot: ${screenshot}`);
}

// AXe starts one input service per simulator (`axe hid-broker`) on its first input and leaves
// it running; it stops by itself once idle, which has taken up to two minutes.
function brokers() {
  return run('ps', ['-axww', '-o', 'pid=,args='], { capture: true })
    .stdout.split('\n')
    .map((line) => line.trim())
    .filter((line) => line.includes(`${axeBin} hid-broker`));
}

async function down() {
  const list = devices();
  for (const device of list) {
    if (device.state !== 'Shutdown') {
      simctl(['shutdown', device.udid], { capture: true, allowFail: true });
    }
    simctl(['delete', device.udid], { capture: true });
    console.log(`Deleted ${device.udid}`);
  }
  if (list.length === 0) {
    console.log(`No simulator in ${deviceSet}.`);
  }
  let running = brokers();
  if (running.length > 0) {
    console.log('Waiting for AXe’s input service to stop by itself once idle.');
  }
  const deadline = Date.now() + BROKER_EXIT_TIMEOUT_S * 1000;
  while (running.length > 0 && Date.now() < deadline) {
    await sleep(2000);
    running = brokers();
  }
  if (running.length > 0) {
    fail(
      `AXe's input service is still running after ${BROKER_EXIT_TIMEOUT_S} s:\n${running.join('\n')}`,
    );
  }
}

function parseSpeechArguments(args) {
  const options = {};
  const words = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--clear') {
      options.clear = true;
    } else if (['--voice', '--file', '--app'].includes(args[i]) && args[i + 1] !== undefined) {
      options[args[i].slice(2)] = args[i + 1];
      i += 1;
    } else if (args[i].startsWith('--')) {
      fail(`Unexpected argument ${args[i]}.\n\n${USAGE}`);
    } else {
      words.push(args[i]);
    }
  }
  const text = words.join(' ').trim();
  const sources = [Boolean(text), Boolean(options.file), Boolean(options.clear)].filter(Boolean);
  if (sources.length !== 1) {
    fail(`speech takes text, --file or --clear, one of them.\n\n${USAGE}`);
  }
  if (options.voice && !text) {
    fail('--voice goes with text to speak.');
  }
  return { ...options, text };
}

/** The seconds of 16-bit mono audio in a WAV file's data chunk. */
function wavSeconds(bytes) {
  let offset = 12;
  let sampleRate = 0;
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      sampleRate = bytes.readUInt32LE(offset + 12);
    } else if (id === 'data' && sampleRate > 0) {
      return size / (sampleRate * 2);
    }
    offset += 8 + size + (size % 2);
  }
  fail('The staged speech is not a WAV file with a data chunk.');
}

function speech(args) {
  const options = parseSpeechArguments(args);
  const app = options.app ?? DEFAULT_APP;
  const { udid } = bootedDevice();
  const container = simctl(['get_app_container', udid, app, 'data'], {
    capture: true,
    allowFail: true,
  });
  if (container.status !== 0) {
    fail(`${app} is not installed on ${udid}; install the Simulator build first.`);
  }
  const target = join(container.stdout.trim(), STAGED_SPEECH);
  if (options.clear) {
    rmSync(target, { force: true });
    return console.log(`Cleared the staged speech for ${app}.`);
  }
  const work = mkdtempSync(join(tmpdir(), 'openwhispr-speech-'));
  try {
    const wav = join(work, 'speech.wav');
    if (options.file) {
      run('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', resolve(options.file), wav], {
        capture: true,
      });
    } else {
      // The text goes through a file, so it stays off the command line other processes can read.
      const textFile = join(work, 'speech.txt');
      writeFileSync(textFile, options.text);
      run(
        'say',
        [
          ...(options.voice ? ['-v', options.voice] : []),
          '--file-format=WAVE',
          '--data-format=LEI16@16000',
          '-o',
          wav,
          '-f',
          textFile,
        ],
        { capture: true },
      );
    }
    const seconds = wavSeconds(readFileSync(wav));
    mkdirSync(dirname(target), { recursive: true });
    // Renaming a finished copy into place keeps a take from reading half a file.
    copyFileSync(wav, `${target}.partial`);
    renameSync(`${target}.partial`, target);
    console.log(`Staged ${seconds.toFixed(2)} s of speech for ${app} on ${udid}.`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function provider(args) {
  const options = parseOptions(args, ['port', 'transcript', 'reply', 'log', 'audio-dir']);
  const port = Number(options.port ?? DEFAULT_PROVIDER_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    fail(`--port takes a port number, not ${options.port}.`);
  }
  const log = resolve(options.log ?? join(home, 'provider-requests.jsonl'));
  const standIn = await startStandInProvider({
    port,
    transcript: options.transcript ?? DEFAULT_TRANSCRIPT,
    reply: options.reply,
    log,
    audioDir: options['audio-dir'] && resolve(options['audio-dir']),
  });
  console.log(`Stand-in provider at ${standIn.baseUrl} (model stand-in)`);
  console.log(`Requests: ${log}`);
  await new Promise((done) => {
    process.once('SIGINT', done);
    process.once('SIGTERM', done);
  });
  await standIn.close();
}

async function main([command, ...args]) {
  if (process.platform !== 'darwin') {
    fail('The iOS simulator needs macOS with Xcode.');
  }
  switch (command) {
    case 'up':
      return up(args);
    case 'axe': {
      await ensureAxe();
      return axe(args, { allowFail: true }).status ?? 1;
    }
    case 'simctl':
      return simctl(args, { allowFail: true }).status ?? 1;
    case 'check':
      await ensureAxe();
      return check(args);
    case 'speech':
      return speech(args);
    case 'provider':
      return provider(args);
    case 'udid':
      return console.log(theDevice().udid);
    case 'down':
      return down();
    case undefined:
    case 'help':
    case '--help':
      return console.log(USAGE);
    default:
      fail(`Unknown command ${command}.\n\n${USAGE}`);
  }
}

try {
  const status = await main(process.argv.slice(2));
  process.exitCode = typeof status === 'number' ? status : 0;
} catch (error) {
  if (!(error instanceof Failure)) {
    throw error;
  }
  console.error(`simulator: ${error.message}`);
  process.exitCode = 1;
}
