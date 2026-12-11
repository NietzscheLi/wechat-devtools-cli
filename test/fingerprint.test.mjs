import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fingerprintDirectory } from '../src/fingerprint.mjs';

test('产物指纹随文件变化，忽略私有配置文件', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wx-fingerprint-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'pages'), { recursive: true });
  await writeFile(path.join(root, 'app.js'), 'App({})');
  await writeFile(path.join(root, 'pages', 'index.js'), 'Page({})');

  const first = fingerprintDirectory(root);
  assert.equal(first.fileCount, 2);
  assert.match(first.hash, /^[0-9a-f]{40}$/);

  await writeFile(path.join(root, 'project.private.config.json'), '{}');
  assert.equal(fingerprintDirectory(root).hash, first.hash);

  await new Promise((resolve) => setTimeout(resolve, 10));
  await writeFile(path.join(root, 'pages', 'index.js'), 'Page({ changed: true })');
  const changed = fingerprintDirectory(root);
  assert.notEqual(changed.hash, first.hash);
  assert.equal(changed.latestFile, path.join('pages', 'index.js'));
});
