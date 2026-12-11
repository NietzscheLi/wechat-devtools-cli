import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, resolveCliPath } from '../src/config.mjs';

test('配置会校验并去重 appids', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wx-config-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  await writeFile(file, JSON.stringify({
    configVersion: 1,
    projects: [
      { name: 'a', path: '../a', appids: ['wx1417dada26fd0e20', 'bad', 'wx1417dada26fd0e20'] },
      { name: 'b', path: '../b', appids: [] },
    ],
    cliPath: { macos: '/configured/cli' },
    defaults: { versionTemplate: '{packageVersion}-{date}-{time}' },
  }));
  const loaded = await loadConfig(file);
  assert.deepEqual(loaded.config.projects[0].appids, ['wx1417dada26fd0e20']);
  assert.equal(loaded.config.projects.length, 2);
  assert.equal(loaded.config.defaults.versionTemplate, '{packageVersion}-{date}-{time}');
  assert.match(loaded.warnings.join('\n'), /非法 AppID/);
  assert.equal(resolveCliPath(loaded.config, { WX_CLI: '/env/cli' }, 'darwin').path, '/configured/cli');
});

test('损坏配置回退默认配置并保留风险警告', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wx-config-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  await writeFile(file, '{broken');
  const loaded = await loadConfig(file);
  assert.equal(loaded.state, 'invalid');
  assert.deepEqual(loaded.config.projects[0].appids, []);
  assert.match(loaded.warnings.join('\n'), /回退项目 appid/);
});
