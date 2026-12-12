import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const { IOSConfig, compileModsAsync, withPlugins } = require('expo/config-plugins');
const { expo } = require('../../app.base.json');
const projectRoot = resolve(__dirname, '../..');

// iOS Release builds stopped at "Bundle React Native code and images" when the
// checkout path held a space: the bundle line passed react-native-xcode.sh's path
// to Sentry's wrapper unquoted, so /bin/sh split it at the space.
test("Sentry's bundle phase passes react-native-xcode.sh's path whole when it holds a space", async () => {
  // Node resolves the scripts to their real path, which on macOS goes through /private.
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'openwhispr-sentry-bundle-')));
  try {
    execFileSync('tar', [
      '-xf',
      require.resolve('expo/template.tgz'),
      '-C',
      scratch,
      '--strip-components',
      '1',
      'package/ios/HelloWorld.xcodeproj/project.pbxproj',
    ]);
    const sentryPlugins = expo.plugins.filter(
      (entry: string | [string, unknown]) =>
        (Array.isArray(entry) ? entry[0] : entry) === '@sentry/react-native/expo',
    );
    expect(sentryPlugins).toHaveLength(1);
    const config = withPlugins({ ...expo, _internal: { projectRoot } }, sentryPlugins);
    await compileModsAsync(config, { projectRoot: scratch, platforms: ['ios'] });

    const project = IOSConfig.XcodeUtils.getPbxproj(scratch);
    const phase = project.pbxItemByComment(
      'Bundle React Native code and images',
      'PBXShellScriptBuildPhase',
    );
    const script: string = JSON.parse(phase.shellScript);
    const bundleLine = script.split('\n').find((line) => line.includes('sentry-xcode.sh'));
    expect(bundleLine).toBeDefined();

    // Both scripts resolve from the working directory, as they do from ios/ in Xcode.
    const app = join(scratch, 'Application Support', 'my app');
    const reactNativeXcode = join(app, 'node_modules/react-native/scripts/react-native-xcode.sh');
    await mkdir(join(app, 'ios'), { recursive: true });
    for (const name of ['@sentry/react-native', 'react-native']) {
      await mkdir(join(app, 'node_modules', name, 'scripts'), { recursive: true });
      await writeFile(join(app, 'node_modules', name, 'package.json'), JSON.stringify({ name }));
    }
    const sentryXcode = join(app, 'node_modules/@sentry/react-native/scripts/sentry-xcode.sh');
    await writeFile(sentryXcode, `printf '%s\\n' "$@" > "${join(scratch, 'arguments.txt')}"\n`);
    await writeFile(reactNativeXcode, '');

    execFileSync(phase.shellPath, ['-c', bundleLine as string], {
      cwd: join(app, 'ios'),
      env: { PATH: process.env.PATH, NODE_BINARY: process.execPath },
    });

    const received = await readFile(join(scratch, 'arguments.txt'), 'utf8');
    expect(received).toBe(`${reactNativeXcode}\n`);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
