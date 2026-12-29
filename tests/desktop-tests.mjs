#!/usr/bin/env node
/**
 * Desktop app configuration tests (pure Node, no Electron).
 */
import assert from 'assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  DEFAULT_SETTINGS,
  configPaths,
  deriveServerEnv,
  ensureConfigFile,
  parseCliOverrides,
  readConfigFile,
  validateSettings,
  writeConfigFile,
} from '../desktop/config.js';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${error.stack || error.message}`);
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'multilab-desktop-test-'));
const tutorialsDir = path.join(tmp, 'tutorials');
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(tutorialsDir, { recursive: true });

try {
  test('configPaths resolves config, default data, and bundled tutorials', () => {
    const paths = configPaths('/user/data', { bundledTutorialsDir: '/app/builtin-tutorials' });
    assert.equal(paths.configPath, path.join('/user/data', 'config.json'));
    assert.equal(paths.defaultDataDir, path.join('/user/data', 'data'));
    assert.equal(paths.bundledTutorials, '/app/builtin-tutorials');
  });

  test('missing config file yields defaults', () => {
    const { settings, warnings } = readConfigFile(path.join(tmp, 'missing', 'config.json'));
    assert.deepEqual(settings, DEFAULT_SETTINGS);
    assert.deepEqual(warnings, []);
  });

  test('validateSettings accepts defaults, valid paths, and known ports', () => {
    const empty = validateSettings({});
    assert.equal(empty.ok, true);
    assert.deepEqual(empty.settings, DEFAULT_SETTINGS);
    const full = validateSettings({ tutorialsDir, runtimeDataDir: dataDir, port: 4123, extra: 'ignored' });
    assert.equal(full.ok, true);
    assert.deepEqual(full.settings, { tutorialsDir, runtimeDataDir: dataDir, port: 4123 });
    assert.equal('extra' in full.settings, false);
    assert.equal(validateSettings({ port: 1024 }).ok, true);
    assert.equal(validateSettings({ port: 65535 }).ok, true);
    assert.equal(validateSettings({ port: '3210' }).settings.port, 3210);
  });

  test('validateSettings rejects invalid paths and ports', () => {
    assert.equal(validateSettings({ tutorialsDir: 'relative/path' }).ok, false);
    assert.equal(validateSettings({ tutorialsDir: path.join(tmp, 'does-not-exist') }).ok, false);
    const filePath = path.join(tmp, 'not-a-dir');
    fs.writeFileSync(filePath, 'x');
    assert.equal(validateSettings({ tutorialsDir: filePath }).ok, false);
    assert.equal(validateSettings({ runtimeDataDir: filePath }).ok, false);
    assert.equal(validateSettings({ runtimeDataDir: path.join(tmp, 'new-data') }).ok, true);
    for (const port of [0, 80, 1023, 65536, 3000.5, 'abc', -1, null]) {
      const result = validateSettings({ port });
      if (port === null) assert.equal(result.ok, true);
      else assert.equal(result.ok, false, `port ${port} should be rejected`);
    }
    assert.equal(validateSettings('nope').ok, false);
  });

  test('writeConfigFile and readConfigFile round-trip', () => {
    const configPath = path.join(tmp, 'roundtrip', 'config.json');
    writeConfigFile(configPath, { tutorialsDir, runtimeDataDir: dataDir, port: 3456 });
    const { settings, warnings } = readConfigFile(configPath);
    assert.deepEqual(warnings, []);
    assert.deepEqual(settings, { tutorialsDir, runtimeDataDir: dataDir, port: 3456 });
    const written = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.equal(written.tutorialsDir, tutorialsDir);
  });

  test('ensureConfigFile creates default config once and keeps existing settings', () => {
    const configPath = path.join(tmp, 'fresh', 'config.json');
    assert.equal(ensureConfigFile(configPath), true);
    assert.deepEqual(readConfigFile(configPath).settings, DEFAULT_SETTINGS);
    assert.equal(ensureConfigFile(configPath), false);
    writeConfigFile(configPath, { tutorialsDir, runtimeDataDir: dataDir, port: 4567 });
    assert.equal(ensureConfigFile(configPath), false);
    assert.equal(readConfigFile(configPath).settings.port, 4567);
  });

  test('corrupt or partially invalid config falls back to defaults with warnings', () => {
    const corrupt = path.join(tmp, 'corrupt.json');
    fs.writeFileSync(corrupt, '{not json');
    const bad = readConfigFile(corrupt);
    assert.deepEqual(bad.settings, DEFAULT_SETTINGS);
    assert.equal(bad.warnings.length, 1);
    const invalid = path.join(tmp, 'invalid.json');
    fs.writeFileSync(invalid, JSON.stringify({ tutorialsDir: 'relative', port: 80 }));
    const fallback = readConfigFile(invalid);
    assert.deepEqual(fallback.settings, DEFAULT_SETTINGS);
    assert.equal(fallback.warnings.length, 1);
  });

  test('deriveServerEnv sets loopback production server env from settings', () => {
    const paths = configPaths('/user/data', { bundledTutorialsDir: '/app/builtin-tutorials' });
    const base = { PATH: '/usr/bin', HOST: '0.0.0.0', PORT: '1', TUTORIALS_DIR: '/stale', HOST_SAVES_DIR: '/stale', MULTILAB_DEV_TOOLS: '1', NODE_ENV: 'development' };
    const env = deriveServerEnv({
      settings: { tutorialsDir: null, runtimeDataDir: null, port: 3000 },
      paths,
      baseEnv: base,
    });
    assert.equal(env.HOST, '127.0.0.1');
    assert.equal(env.MULTILAB_DESKTOP, '1');
    assert.equal(env.PORT, '3000');
    assert.equal(env.NODE_ENV, 'production');
    assert.equal(env.RUNTIME_STATE_DIR, paths.defaultDataDir);
    assert.equal(env.PACKAGE_LIBRARY_DIR, path.join(paths.defaultDataDir, 'packages'));
    assert.equal('TUTORIALS_DIR' in env, false);
    assert.equal('HOST_SAVES_DIR' in env, false);
    assert.equal(env.MULTILAB_DEV_TOOLS, '1');

    const custom = deriveServerEnv({
      settings: { tutorialsDir, runtimeDataDir: dataDir, port: 4111 },
      paths,
      baseEnv: base,
    });
    assert.equal(custom.TUTORIALS_DIR, tutorialsDir);
    assert.equal(custom.RUNTIME_STATE_DIR, dataDir);
    assert.equal(custom.PACKAGE_LIBRARY_DIR, path.join(dataDir, 'packages'));
    assert.equal(custom.PORT, '4111');
  });

  test('parseCliOverrides parses flags, resolves relative paths, and reports errors', () => {
    const parsed = parseCliOverrides([
      `--tutorials-dir=${tutorialsDir}`,
      '--data-dir', dataDir,
      '--port', '4567',
    ]);
    assert.deepEqual(parsed.errors, []);
    assert.deepEqual(parsed.overrides, { tutorialsDir, runtimeDataDir: dataDir, port: 4567 });

    const bad = parseCliOverrides(['--tutorials-dir', path.join(tmp, 'missing'), '--port', '80', '--data-dir']);
    assert.equal(bad.errors.length, 3);
    assert.deepEqual(bad.overrides, {});
  });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('');
console.log(`Desktop tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
