import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assertMinimumVersion,
  compareVersions,
  detectCliVersion,
  previewArgs,
  uploadArgs,
} from '../src/devtools-cli.mjs';

test('版本比较按数字段进行', () => {
  assert.equal(compareVersions('1.06.2501000', '1.06.0'), 1);
  assert.equal(compareVersions('1.6.0', '1.06.0'), 0);
  assert.equal(compareVersions('1.05.9', '1.06.0'), -1);
  assert.doesNotThrow(() => assertMinimumVersion('1.06.1', '1.06.0'));
  assert.throws(() => assertMinimumVersion('1.05.9', '1.06.0'), /版本过低/);
});

test('CLI 无版本命令时从安装元数据读取版本', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wx-version-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const macos = path.join(root, 'Contents', 'MacOS');
  const app = path.join(root, 'Contents', 'Resources', 'app.nw');
  await mkdir(macos, { recursive: true });
  await mkdir(app, { recursive: true });
  const cli = path.join(macos, 'cli');
  await writeFile(cli, '#!/bin/sh\necho help only\n');
  await chmod(cli, 0o755);
  await writeFile(path.join(app, 'package.json'), '{"version":"2.01.2510290"}');
  assert.equal(detectCliVersion(cli, { platform: 'darwin' }).version, '2.01.2510290');
});

test('Windows 新版从 app.asar.unpacked/package.json 读取版本', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wx-version-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const resources = path.join(root, 'resources', 'app.asar.unpacked');
  await mkdir(resources, { recursive: true });
  const cli = path.join(root, 'cli.bat');
  await writeFile(cli, 'cli\r\n');
  await writeFile(path.join(resources, 'package.json'), '{"version":"2.02.2608080"}');
  assert.equal(detectCliVersion(cli, { platform: 'win32' }).version, '2.02.2608080');
});

test('命令构造使用 CLI v2 长参数', () => {
  assert.deepEqual(uploadArgs({
    projectPath: '/p',
    version: '1.2.0',
    description: 'release',
    infoOutput: '/i.json',
  }), ['upload', '--project', '/p', '--version', '1.2.0', '--desc', 'release', '--info-output', '/i.json']);

  assert.deepEqual(previewArgs({
    projectPath: '/p',
    compileCondition: '{"pathName":"pages/a"}',
    infoOutput: '',
  }), ['preview', '--project', '/p', '--qr-format', 'terminal', '--compile-condition', '{"pathName":"pages/a"}']);
});
