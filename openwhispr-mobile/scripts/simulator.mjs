#!/usr/bin/env node
// One iOS simulator per home folder, driven for validation: taps, typing, accessibility reads and
// screenshots through AXe (https://github.com/cameroncooke/AXe, GPL-3.0), which this script
// downloads at a pinned version and checks against its SHA-256. AXe is never committed or shipped.
// Run `node scripts/simulator.mjs help` for the commands.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const AXE_VERSION = '2.3.0';
const AXE_URL = `https://github.com/cameroncooke/AXe/releases/download/v${AXE_VERSION}/AXe-macOS-v${AXE_VERSION}-universal.tar.gz`;
const AXE_SHA256 = '30ce35792b98bf65374383ff68c764a55241402b4948f8bf660b156ddcb0357a';

const DEVICE_NAME = 'OpenWhispr validation';
const DEFAULT_DEVICE_TYPE = 'iPhone 17';
const DEFAULT_BOOT_TIMEOUT_S = 600;
const SETTINGS_APP = 'com.apple.Preferences';
const BROKER_EXIT_TIMEOUT_S = 180;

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
