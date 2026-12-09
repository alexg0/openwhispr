import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const { AndroidConfig, XML, compileModsAsync, withPlugins } = require('expo/config-plugins');
const { expo } = require('../../../app.base.json');
const projectRoot = resolve(__dirname, '../../..');

test('repairing the AppsFlyer manifest clash keeps both SDKs out of Android backups', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'openwhispr-backup-rules-'));
  try {
    execFileSync('tar', [
      '-xf',
      require.resolve('expo/template.tgz'),
      '-C',
      scratch,
      '--strip-components',
      '1',
      'package/android/app/src/main/AndroidManifest.xml',
      'package/android/build.gradle',
    ]);
    const backupPlugins = expo.plugins.filter((entry: string | [string, unknown]) => {
      const name = Array.isArray(entry) ? entry[0] : entry;
      return (
        name === 'expo-secure-store' ||
        name === 'react-native-appsflyer' ||
        name === './plugins/android-appsflyer/withAndroidAppsFlyer'
      );
    });
    const config = withPlugins({ ...expo, _internal: { projectRoot } }, backupPlugins);
    await compileModsAsync(config, { projectRoot: scratch, platforms: ['android'] });

    const main = join(scratch, 'android/app/src/main');
    const manifest = await AndroidConfig.Manifest.readAndroidManifestAsync(
      join(main, 'AndroidManifest.xml'),
    );
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest).$;
    const backupAttributes = ['android:fullBackupContent', 'android:dataExtractionRules'];
    expect(app['tools:replace']?.split(',')).toEqual(expect.arrayContaining(backupAttributes));

    const [legacy, modern] = await Promise.all(
      backupAttributes.map(async (attribute) => {
        const resource = app[attribute].replace(/^@/, '');
        return XML.parseXMLAsync(await readFile(join(main, 'res', `${resource}.xml`), 'utf8'));
      }),
    );
    for (const rules of [
      legacy['full-backup-content'],
      modern['data-extraction-rules']['cloud-backup'][0],
      modern['data-extraction-rules']['device-transfer'][0],
    ]) {
      // The preference-only allowlist also keeps the AppsFlyer purchase database out.
      expect(rules.include).toEqual([{ $: { domain: 'sharedpref', path: '.' } }]);
      expect(rules.exclude).toEqual(
        expect.arrayContaining([
          { $: { domain: 'sharedpref', path: 'SecureStore' } },
          { $: { domain: 'sharedpref', path: 'appsflyer-data' } },
          { $: { domain: 'sharedpref', path: 'appsflyer-purchase-data' } },
        ]),
      );
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
