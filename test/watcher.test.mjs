import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { watchProjectDirectory } from '../src/watcher.mjs';

test('监听器只在文件签名变化时回调并忽略本机私有配置', { concurrency: false }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wx-watcher-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'pages'), { recursive: true });

  const changes = [];
  const ready = new Promise((resolve) => {
    const watcher = watchProjectDirectory(root, {
      settleMs: 100,
      pollIntervalMs: 50,
      onReady: resolve,
      onChange: (change) => changes.push(change),
    });
    t.after(() => watcher.close());
  });
  await ready;

  await writeFile(path.join(root, 'pages', 'index.js'), 'Page({})');

  await waitFor(() => changes.length > 0);
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0].paths, [path.join('pages', 'index.js')]);

  await writeFile(path.join(root, 'project.private.config.json'), '{}');
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(changes.length, 1);
});

async function waitFor(predicate, timeoutMs = 5000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待文件变化超时');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
