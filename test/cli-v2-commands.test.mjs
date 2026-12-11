import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  autoArgs,
  autoPreviewArgs,
  autoReplayArgs,
  buildNpmArgs,
  cloudEnvListArgs,
  cloudFunctionsDeployArgs,
  cloudFunctionsDownloadArgs,
  cloudFunctionsIncDeployArgs,
  cloudFunctionsInfoArgs,
  cloudFunctionsListArgs,
  loginArgs,
  openArgs,
  openOtherArgs,
  previewArgs,
  quitArgs,
  shouldCheckLogin,
  withGlobalCliOptions,
} from '../src/devtools-cli.mjs';
import { discoverCloudFunctions } from '../src/project.mjs';

const entry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/wechat-devtools.mjs');

test('CLI v2 新增命令构造与全局选项透传正确', () => {
  assert.deepEqual(
    autoPreviewArgs({ projectPath: '/p', autoPreviewType: 'pc', infoOutput: '/tmp/i.json' }),
    ['auto-preview', '--project', '/p', '--auto-preview-type', 'pc', '--info-output', '/tmp/i.json'],
  );
  assert.deepEqual(
    buildNpmArgs({ projectPath: '/p', compileType: 'miniprogram' }),
    ['build-npm', '--project', '/p', '--compile-type', 'miniprogram'],
  );
  assert.deepEqual(
    openArgs({ projectPath: '/p', pureSimulator: true }),
    ['open', '--project', '/p', '--pure-simulator'],
  );
  assert.deepEqual(openArgs({}), ['open']);
  assert.deepEqual(openOtherArgs('/p'), ['open-other', '--project', '/p']);
  assert.deepEqual(quitArgs(), ['quit']);
  assert.deepEqual(
    loginArgs({ qrFormat: 'terminal', qrSize: 'small', resultOutput: '/tmp/r.json' }),
    ['login', '--qr-format', 'terminal', '--qr-size', 'small', '--result-output', '/tmp/r.json'],
  );
  assert.deepEqual(
    previewArgs({ projectPath: '/p', qrSize: 'small' }),
    ['preview', '--project', '/p', '--qr-format', 'terminal', '--qr-size', 'small'],
  );
  assert.deepEqual(
    autoArgs({ projectPath: '/p', autoPort: 9420, autoAccount: 'o123' }),
    ['auto', '--project', '/p', '--auto-port', '9420', '--auto-account', 'o123'],
  );
  assert.deepEqual(
    autoReplayArgs({ projectPath: '/p', replayAll: true }),
    ['auto-replay', '--project', '/p', '--replay-all'],
  );
  assert.deepEqual(
    cloudEnvListArgs({ projectPath: '/p' }),
    ['cloud', 'env', 'list', '--project', '/p'],
  );
  assert.deepEqual(
    cloudEnvListArgs({ appid: 'wx0038dc54f33137df', extAppid: 'wx1417dada26fd0e20' }),
    ['cloud', 'env', 'list', '--appid', 'wx0038dc54f33137df', '--ext-appid', 'wx1417dada26fd0e20'],
  );
  assert.deepEqual(
    cloudFunctionsListArgs({ envId: 'env-1', projectPath: '/p' }),
    ['cloud', 'functions', 'list', '--env', 'env-1', '--project', '/p'],
  );
  assert.deepEqual(
    cloudFunctionsInfoArgs({ envId: 'env-1', names: ['fnA', 'fnB'], projectPath: '/p' }),
    ['cloud', 'functions', 'info', '--env', 'env-1', '--names', 'fnA', 'fnB', '--project', '/p'],
  );
  assert.deepEqual(
    cloudFunctionsDeployArgs({ envId: 'env-1', names: ['fnA'], remoteNpmInstall: true, projectPath: '/p' }),
    ['cloud', 'functions', 'deploy', '--env', 'env-1', '--remote-npm-install', '--names', 'fnA', '--project', '/p'],
  );
  assert.deepEqual(
    cloudFunctionsIncDeployArgs({ envId: 'env-1', name: 'fnA', file: 'index.js', projectPath: '/p' }),
    ['cloud', 'functions', 'inc-deploy', '--env', 'env-1', '--name', 'fnA', '--file', 'index.js', '--project', '/p'],
  );
  assert.deepEqual(
    cloudFunctionsDownloadArgs({ envId: 'env-1', name: 'fnA', targetPath: '/tmp/fnA', projectPath: '/p' }),
    ['cloud', 'functions', 'download', '--env', 'env-1', '--name', 'fnA', '--path', '/tmp/fnA', '--project', '/p'],
  );
  assert.deepEqual(
    withGlobalCliOptions(['quit'], { port: 18888, lang: 'zh', debug: true }),
    ['quit', '--port', '18888', '--lang', 'zh', '--debug'],
  );

  assert.equal(shouldCheckLogin('preview', 'remote-only'), true);
  assert.equal(shouldCheckLogin('auto-preview', 'remote-only'), true);
  assert.equal(shouldCheckLogin('cloud', 'remote-only'), true);
  assert.equal(shouldCheckLogin('build-npm', 'remote-only'), false);
  assert.equal(shouldCheckLogin('open', 'remote-only'), false);
  assert.equal(shouldCheckLogin('quit', 'remote-only'), false);
  assert.equal(shouldCheckLogin('login', 'always'), false);
});

test('discoverCloudFunctions 自动识别 cloudfunctionRoot 下的云函数目录', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wx-cloud-fn-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'cloudfunctions', 'login'), { recursive: true });
  await mkdir(path.join(root, 'cloudfunctions', 'pay'), { recursive: true });
  await writeFile(path.join(root, 'project.config.json'), JSON.stringify({
    appid: 'wx0038dc54f33137df',
    cloudfunctionRoot: 'cloudfunctions/',
  }));

  const discovered = await discoverCloudFunctions(root);
  assert.deepEqual(discovered.functions, ['login', 'pay']);
  assert.equal(discovered.root, path.join(root, 'cloudfunctions'));
});

test('官方 CLI v2 子命令集成测试：auto-preview、build-npm、open、cloud 子命令与全局参数', { concurrency: false }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wx-cli-v2-integration-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  await mkdir(project);
  await writeFile(path.join(project, 'project.config.json'), '{"appid":"wx0038dc54f33137df"}');

  const log = path.join(root, 'cli.log');
  const cli = path.join(root, 'fake-cli.sh');
  await writeFile(cli, `#!/bin/sh
printf '%s\\n' "$*" >> "$WX_FAKE_LOG"
case "$1" in
  --version) echo '2.02.2609250' ;;
  islogin) echo 'true' ;;
esac
exit 0
`);
  await chmod(cli, 0o755);

  const config = path.join(root, 'config.json');
  await writeFile(config, JSON.stringify({
    cliPath: { macos: cli },
    projects: [{ name: 'demo', path: project, appids: [] }],
  }));
  const env = { ...process.env, WX_FAKE_LOG: log };

  // 1. auto-preview --auto-preview-type pc --lang zh --port 19999
  const ap = run(['auto-preview', '--config', config, '--profile', 'demo', '--auto-preview-type', 'pc', '--lang', 'zh', '--port', '19999'], env);
  assert.equal(ap.status, 0, `${ap.stdout}\n${ap.stderr}`);
  let output = await readFile(log, 'utf8');
  assert.match(output, /auto-preview --project .*project --auto-preview-type pc --port 19999 --lang zh/);

  // 2. build-npm --compile-type miniprogram (跳过 islogin)
  await writeFile(log, '');
  const npm = run(['build-npm', '--config', config, '--profile', 'demo', '--compile-type', 'miniprogram'], env);
  assert.equal(npm.status, 0, `${npm.stdout}\n${npm.stderr}`);
  output = await readFile(log, 'utf8');
  assert.match(output, /build-npm --project .*project --compile-type miniprogram/);
  assert.doesNotMatch(output, /^islogin/m);

  // 3. open --pure-simulator 与 open --no-project
  await writeFile(log, '');
  const open = run(['open', '--config', config, '--profile', 'demo', '--pure-simulator'], env);
  assert.equal(open.status, 0, `${open.stdout}\n${open.stderr}`);
  output = await readFile(log, 'utf8');
  assert.match(output, /open --project .*project --pure-simulator/);

  await writeFile(log, '');
  const openBlank = run(['open', '--config', config, '--no-project'], env);
  assert.equal(openBlank.status, 0, `${openBlank.stdout}\n${openBlank.stderr}`);
  output = await readFile(log, 'utf8');
  assert.match(output, /^open$/m);

  // 4. cloud functions deploy -e test-env --names fnA fnB -r
  await writeFile(log, '');
  const cloudDeploy = run([
    'cloud', 'functions', 'deploy',
    '--config', config, '--profile', 'demo',
    '-e', 'test-env', '--names', 'fnA', 'fnB', '-r',
  ], env);
  assert.equal(cloudDeploy.status, 0, `${cloudDeploy.stdout}\n${cloudDeploy.stderr}`);
  output = await readFile(log, 'utf8');
  assert.match(output, /cloud functions deploy --env test-env --remote-npm-install --names fnA fnB --project .*project/);

  // 5. cloud env list --appid wx0038dc54f33137df（无需项目目录）
  await writeFile(log, '');
  const cloudEnv = run([
    'cloud', 'env', 'list',
    '--config', config,
    '--appid', 'wx0038dc54f33137df',
  ], env);
  assert.equal(cloudEnv.status, 0, `${cloudEnv.stdout}\n${cloudEnv.stderr}`);
  output = await readFile(log, 'utf8');
  assert.match(output, /cloud env list --appid wx0038dc54f33137df/);
});

function run(args, env) {
  return spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8', env });
}
