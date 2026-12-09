const fs = require('node:fs/promises');
const path = require('node:path');
const {
  AndroidConfig,
  CodeGenerator,
  withAndroidManifest,
  withDangerousMod,
  withProjectBuildGradle,
} = require('expo/config-plugins');

const backupResources = {
  'android:fullBackupContent': 'openwhispr_backup_rules',
  'android:dataExtractionRules': 'openwhispr_data_extraction_rules',
};

module.exports = function withAndroidAppsFlyer(config) {
  config = withProjectBuildGradle(config, (cfg) => {
    // Expo sets kotlinVersion from the active toolchain; AppsFlyer reads a different key.
    cfg.modResults.contents = CodeGenerator.mergeContents({
      src: cfg.modResults.contents,
      newSrc: 'ext.kotlin_stdlib_version = ext.kotlinVersion',
      tag: 'openwhispr-appsflyer-kotlin-stdlib',
      anchor: /^apply plugin: ["']expo-root-project["']\s*$/,
      offset: 1,
      comment: '//',
    }).contents;
    return cfg;
  });

  config = withAndroidManifest(config, (cfg) => {
    const manifest = AndroidConfig.Manifest.ensureToolsAvailable(cfg.modResults);
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest).$;
    const replace = new Set(
      app['tools:replace']
        ?.split(',')
        .map((name) => name.trim())
        .filter(Boolean),
    );
    for (const [attribute, resource] of Object.entries(backupResources)) {
      app[attribute] = `@xml/${resource}`;
      replace.add(attribute);
    }
    app['tools:replace'] = [...replace].join(',');
    return cfg;
  });

  return withDangerousMod(config, [
    'android',
    async (cfg) => {
      const destination = path.join(cfg.modRequest.platformProjectRoot, 'app/src/main/res/xml');
      await fs.mkdir(destination, { recursive: true });
      for (const resource of Object.values(backupResources)) {
        const file = `${resource}.xml`;
        await fs.copyFile(path.join(__dirname, 'res', file), path.join(destination, file));
      }
      return cfg;
    },
  ]);
};
