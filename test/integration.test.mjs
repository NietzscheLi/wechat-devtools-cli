import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const entry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/wechat-devtools.mjs');

test('dry-run 只生成计划，实际上传按需创建临时项目（不同 AppID 用临时副本，相同 AppID 直传）', { concurrency: false }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wx-integration-'));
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
  cache) [ "$2" = '-h' ] && echo 'storage file session auth network compile all' ;;
esac
exit 0
`);
  await chmod(cli, 0o755);

  const config = path.join(root, 'upload.config.json');
  await writeFile(config, JSON.stringify({
    minimumCliVersion: '1.06.0',
    cliPath: { macos: cli },
    projects: [{
      name: 'integration',
      path: project,
      buildDirectory: 'build',
      searchParents: 5,
      appids: ['wx1417dada26fd0e20', 'wx0038dc54f33137df'],
    }],
    defaults: {
      action: 'upload',
      description: 'test',
      versionTemplate: '{date}-{time}',
      loginPolicy: 'always',
      cacheTypes: ['compile'],
    },
  }));

  const env = { ...process.env, WX_FAKE_LOG: log };
  const resultJson = path.join(root, 'result.json');
  const dry = run([
    'upload',
    '--config', config,
    '--profile', 'integration',
    '-v', '1.0.0',
    '-d', 'release note',
    '--result-json', resultJson,
    '--dry-run',
  ], env);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /未创建临时目录/);
  assert.match(dry.stdout, /<临时项目:wx1417dada26fd0e20>/);
  assert.match(dry.stdout, new RegExp(escapeRegex(project)));
  const structured = JSON.parse(await readFile(resultJson, 'utf8'));
  assert.equal(structured.status, 'dry-run');
  assert.equal(structured.commands.length, 2);
  let lines = (await readFile(log, 'utf8')).trim().split('\n');
  assert.deepEqual(lines, ['--version']);

  await writeFile(log, '');
  const actual = run(['upload', '--config', config, '--profile', 'integration', '--version', '1.0.0'], env);
  assert.equal(actual.status, 0, `${actual.stdout}\n${actual.stderr}`);
  lines = (await readFile(log, 'utf8')).trim().split('\n');
  const uploadLines = lines.filter((line) => line.startsWith('upload '));
  const closeLines = lines.filter((line) => line.startsWith('close --project '));
  assert.equal(uploadLines.length, 2);
  // 只有 wx1417dada26fd0e20 与项目默认不同，因此只创建并关闭 1 个临时项目
  assert.equal(closeLines.length, 1);
  assert.ok(lines.includes('islogin'));

  const tempUploadMatch = uploadLines[0].match(/--project ([^ ]+)/);
  assert.ok(tempUploadMatch, uploadLines[0]);
  assert.notEqual(tempUploadMatch[1], project);
  await assert.rejects(readFile(path.join(tempUploadMatch[1], 'project.config.json')));

  const directUploadMatch = uploadLines[1].match(/--project ([^ ]+)/);
  assert.ok(directUploadMatch, uploadLines[1]);
  assert.equal(directUploadMatch[1], project);
  assert.match(await readFile(path.join(project, 'project.config.json'), 'utf8'), /wx0038dc54f33137df/);
});

test('cache 会探测 session 拼写并按类型执行，且默认 remote-only 跳过登录检测', { concurrency: false }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wx-cache-integration-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  await mkdir(project);
  await writeFile(path.join(project, 'project.config.json'), '{"appid":"wx0038dc54f33137df"}');
  const log = path.join(root, 'cli.log');
  const cli = path.join(root, 'fake-cli.sh');
  await writeFile(cli, `#!/bin/sh
printf '%s\\n' "$*" >> "$WX_FAKE_LOG"
case "$1" in
  --version) echo '1.06.2501000' ;;
  islogin) echo 'true' ;;
  cache) [ "$2" = '-h' ] && echo 'seeion storage compile all' ;;
esac
exit 0
`);
  await chmod(cli, 0o755);
  const config = path.join(root, 'config.json');
  await writeFile(config, JSON.stringify({
    cliPath: { macos: cli },
    projects: [{ name: 'default', path: project, appids: [] }],
  }));

  const result = run(['cache', '--config', config, '--profile', 'default', '-c', 'session,compile'], {
    ...process.env,
    WX_FAKE_LOG: log,
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const output = await readFile(log, 'utf8');
  assert.match(output, /cache -h/);
  assert.match(output, /cache --clean seeion/);
  assert.match(output, /cache --clean compile/);
  assert.doesNotMatch(output, /^islogin$/m);
});

test('reset-fileutils 不要求有效 appid 且默认跳过登录检测', { concurrency: false }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wx-reset-integration-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  await mkdir(project);
  await writeFile(path.join(project, 'project.config.json'), '{"appid":"touristappid"}');
  const log = path.join(root, 'cli.log');
  const cli = path.join(root, 'fake-cli.sh');
  await writeFile(cli, `#!/bin/sh
printf '%s\\n' "$*" >> "$WX_FAKE_LOG"
[ "$1" = "--version" ] && echo '1.06.2501000'
[ "$1" = "islogin" ] && echo 'true'
exit 0
`);
  await chmod(cli, 0o755);
  const config = path.join(root, 'config.json');
  await writeFile(config, JSON.stringify({
    cliPath: { macos: cli },
    projects: [{ name: 'invalid-appid', path: project, appids: [] }],
  }));

  const result = run(['reset-fileutils', '--config', config, '--profile', 'invalid-appid'], {
    ...process.env,
    WX_FAKE_LOG: log,
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const output = await readFile(log, 'utf8');
  assert.match(output, /reset-fileutils --project/);
  assert.doesNotMatch(output, /^islogin$/m);
});

function run(args, env) {
  return spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8', env });
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
