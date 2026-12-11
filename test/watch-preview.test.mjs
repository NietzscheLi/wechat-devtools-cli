import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const entry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/wechat-devtools.mjs');

test('preview 默认执行单次预览并退出', { concurrency: false }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wx-preview-once-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  await mkdir(project);
  await writeFile(path.join(project, 'project.config.json'), '{"appid":"wx0038dc54f33137df"}');

  const log = path.join(root, 'cli.log');
  const cli = path.join(root, 'fake-cli.sh');
  await writeFile(cli, `#!/bin/sh
printf '%s\\n' "$*" >> "$WX_FAKE_LOG"
case "$1" in
  --version|-V) echo '1.06.2501000' ;;
  islogin) echo 'true' ;;
esac
exit 0
`);
  await chmod(cli, 0o755);
  const config = path.join(root, 'config.json');
  await writeFile(config, JSON.stringify({
    cliPath: { macos: cli },
    projects: [{ name: 'once', path: project, appids: [] }],
  }));

  const res = spawnSync(process.execPath, [
    entry, 'preview', '--config', config, '--profile', 'once', '--qr-size', 'small',
  ], {
    encoding: 'utf8',
    env: { ...process.env, WX_FAKE_LOG: log },
  });
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  const logSource = await readFile(log, 'utf8');
  const previewLines = logSource.trim().split('\n').filter((line) => line.startsWith('preview '));
  assert.equal(previewLines.length, 1);
  assert.match(previewLines[0], /preview --project .*project --qr-format terminal --qr-size small/);
});

test('preview --watch 在文件变化后重新生成预览二维码', { concurrency: false }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wx-watch-integration-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  await mkdir(project);
  await writeFile(path.join(project, 'project.config.json'), '{"appid":"wx0038dc54f33137df"}');
  await writeFile(path.join(project, 'app.js'), 'App({})');

  const log = path.join(root, 'cli.log');
  const cli = path.join(root, 'fake-cli.sh');
  await writeFile(cli, `#!/bin/sh
printf '%s\\n' "$*" >> "$WX_FAKE_LOG"
case "$1" in
  --version|-V) echo '1.06.2501000' ;;
  islogin) echo 'true' ;;
esac
exit 0
`);
  await chmod(cli, 0o755);
  const config = path.join(root, 'config.json');
  await writeFile(config, JSON.stringify({
    cliPath: { macos: cli },
    projects: [{ name: 'watch', path: project, buildDirectory: 'build', appids: [] }],
  }));

  const child = spawn(process.execPath, [
    entry,
    'preview',
    '--watch',
    '--config', config,
    '--profile', 'watch',
  ], {
    env: { ...process.env, WX_FAKE_LOG: log },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill('SIGTERM'));

  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });

  await waitFor(async () => (await readFile(log, 'utf8').catch(() => '')).includes('preview '), 8000);
  assert.match(output, /正在监听:/);
  const before = (await readFile(log, 'utf8')).split('\n').filter((line) => line.startsWith('preview ')).length;
  await writeFile(path.join(project, 'app.js'), 'App({ changed: true })');
  await waitFor(async () => (await readFile(log, 'utf8')).split('\n').filter((line) => line.startsWith('preview ')).length > before, 15000);

  child.kill('SIGTERM');
  const code = await new Promise((resolve) => child.once('exit', resolve));
  assert.equal(code, 0, output);
  assert.match(output, /自动预览 #2/);
  assert.match(output, /产物指纹: [0-9a-f]{12}/);
  assert.match(output, /完成时间:/);
  const logSource = await readFile(log, 'utf8');
  assert.match(logSource, /preview --project .*project --qr-format terminal/);
  assert.doesNotMatch(logSource, /close --project/);
});

async function waitFor(predicate, timeoutMs) {
  const started = Date.now();
  while (!(await predicate())) {
    if (Date.now() - started > timeoutMs) throw new Error('等待自动预览超时');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
