import { access } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const REMOTE_ACTIONS = new Set(['upload', 'watch-preview', 'auto-preview', 'cloud']);

export async function assertCliExists(cliPath) {
  try {
    await access(cliPath);
  } catch {
    throw new Error(`未找到微信开发者工具 CLI: ${cliPath}`);
  }
}

export function withGlobalCliOptions(args, { port, lang, debug } = {}) {
  const result = [...args];
  if (port != null && String(port).trim() !== '') result.push('--port', String(port).trim());
  if (lang === 'zh' || lang === 'en') result.push('--lang', lang);
  if (debug) result.push('--debug');
  return result;
}

export function runCli(cliPath, args, { capture = false, env = process.env, platform = process.platform, globalOptions } = {}) {
  const fullArgs = globalOptions ? withGlobalCliOptions(args, globalOptions) : args;
  const invocation = createInvocation(cliPath, fullArgs, platform, env);
  const result = spawnSync(invocation.command, invocation.args, {
    encoding: 'utf8',
    env,
    windowsHide: false,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });

  if (result.error) {
    return { code: -1, stdout: result.stdout ?? '', stderr: result.error.message, error: result.error };
  }
  return {
    code: result.status ?? -1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    signal: result.signal,
  };
}

export function detectCliVersion(cliPath, options = {}) {
  const attempts = [['--version'], ['-V'], ['-h']];
  const outputs = [];
  for (const args of attempts) {
    const result = runCli(cliPath, args, { ...options, capture: true });
    const output = `${result.stdout}\n${result.stderr}`.trim();
    outputs.push(output);
    const version = extractVersion(output);
    if (version) return { version, output, args };
  }
  const installed = detectInstalledVersion(cliPath, options.platform ?? process.platform);
  if (installed) return { version: installed.version, output: installed.source, args: ['<installation-metadata>'] };
  throw new Error(`无法识别微信开发者工具 CLI 版本。输出: ${outputs.filter(Boolean).join(' | ') || '(空)'}`);
}

export function assertMinimumVersion(actual, minimum) {
  if (compareVersions(actual, minimum) < 0) {
    throw new Error(`微信开发者工具 CLI 版本过低: ${actual}，最低要求: ${minimum}`);
  }
}

export function ensureLogin(cliPath, { qrFormat = 'terminal', qrSize = 'small', ...options } = {}) {
  const first = getLoginState(cliPath, options);
  if (first.state === 'logged-in') return { loggedIn: true, performedLogin: false, raw: first.raw };
  if (first.state === 'error' || first.state === 'unknown') {
    throw new Error(`无法可靠判断登录状态: ${first.raw || '(无输出)'}\n请确认开发者工具已启动并开启 设置 → 安全设置 → 服务端口。`);
  }

  const login = runCli(cliPath, loginArgs({ qrFormat, qrSize }), options);
  if (login.code !== 0) throw new Error(`登录失败或超时，CLI 退出码: ${login.code}`);

  const second = getLoginState(cliPath, options);
  if (second.state !== 'logged-in') {
    throw new Error(`登录后仍未检测到有效登录态: ${second.raw || '(无输出)'}`);
  }
  return { loggedIn: true, performedLogin: true, raw: second.raw };
}

export function getLoginState(cliPath, options = {}) {
  const result = runCli(cliPath, ['islogin'], { ...options, capture: true });
  const raw = `${result.stdout}\n${result.stderr}`.trim();
  if (/\btrue\b|已登录/i.test(raw)) return { state: 'logged-in', raw, code: result.code };
  if (/\bfalse\b|未登录/i.test(raw)) return { state: 'logged-out', raw, code: result.code };
  return { state: result.code === 0 ? 'unknown' : 'error', raw, code: result.code };
}

export function shouldCheckLogin(action, policy = 'remote-only') {
  if (action === 'login' || action === 'islogin') return false;
  if (policy === 'never') return false;
  if (policy === 'remote-only') return REMOTE_ACTIONS.has(action);
  return true;
}

export function resolveCacheTokens(cliPath, cacheTypes, options = {}) {
  if (cacheTypes.includes('all')) return ['all'];
  const help = runCli(cliPath, ['cache', '-h'], { ...options, capture: true });
  const output = `${help.stdout}\n${help.stderr}`;
  const sessionToken = /\bsession\b/i.test(output) ? 'session' : /\bseeion\b/i.test(output) ? 'seeion' : 'session';
  return cacheTypes.map((type) => (type === 'session' ? sessionToken : type));
}

export function loginArgs({ qrFormat = 'terminal', qrSize = '', qrOutput = '', resultOutput = '' } = {}) {
  const args = ['login', '--qr-format', qrFormat];
  if (qrFormat === 'terminal' && qrSize && qrSize !== 'default') args.push('--qr-size', qrSize);
  if (qrOutput) args.push('--qr-output', qrOutput);
  if (resultOutput) args.push('--result-output', resultOutput);
  return args;
}

export function isLoginArgs() {
  return ['islogin'];
}

export function uploadArgs({ projectPath, version, description, infoOutput }) {
  const args = ['upload', '--project', projectPath, '--version', version, '--desc', description];
  if (infoOutput) args.push('--info-output', infoOutput);
  return args;
}

export function previewArgs({ projectPath, compileCondition, infoOutput, qrFormat = 'terminal', qrSize = '', qrOutput = '' }) {
  const args = ['preview', '--project', projectPath, '--qr-format', qrFormat];
  if (qrFormat === 'terminal' && qrSize && qrSize !== 'default') args.push('--qr-size', qrSize);
  if (qrOutput) args.push('--qr-output', qrOutput);
  if (compileCondition) args.push('--compile-condition', compileCondition);
  if (infoOutput) args.push('--info-output', infoOutput);
  return args;
}

export function autoPreviewArgs({ projectPath, autoPreviewType = '', infoOutput = '' }) {
  const args = ['auto-preview', '--project', projectPath];
  if (autoPreviewType === 'mobile' || autoPreviewType === 'pc') {
    args.push('--auto-preview-type', autoPreviewType);
  }
  if (infoOutput) args.push('--info-output', infoOutput);
  return args;
}

export function buildNpmArgs({ projectPath, compileType = '' }) {
  const args = ['build-npm', '--project', projectPath];
  if (compileType === 'miniprogram' || compileType === 'plugin') {
    args.push('--compile-type', compileType);
  }
  return args;
}

export function openArgs({ projectPath = '', pureSimulator = false } = {}) {
  const args = ['open'];
  if (projectPath) args.push('--project', projectPath);
  if (pureSimulator) args.push('--pure-simulator');
  return args;
}

export function openOtherArgs(projectPath) {
  return ['open-other', '--project', projectPath];
}

export function closeProjectArgs(projectPath) {
  return projectPath ? ['close', '--project', projectPath] : ['close'];
}

export function quitArgs() {
  return ['quit'];
}

export function resetFileutilsArgs(projectPath) {
  return ['reset-fileutils', '--project', projectPath];
}

export function cacheArgs(projectPath, type) {
  return ['cache', '--clean', type, '--project', projectPath];
}

export function autoArgs({ projectPath, autoPort = '', autoAccount = '' }) {
  const args = ['auto', '--project', projectPath];
  if (autoPort) args.push('--auto-port', String(autoPort));
  if (autoAccount) args.push('--auto-account', autoAccount);
  return args;
}

export function autoReplayArgs({ projectPath, replayAll = false }) {
  const args = ['auto-replay', '--project', projectPath];
  if (replayAll) args.push('--replay-all');
  return args;
}

export function cloudEnvListArgs(target) {
  return appendCloudTarget(['cloud', 'env', 'list'], target);
}

export function cloudFunctionsListArgs({ envId, ...target }) {
  return appendCloudTarget(['cloud', 'functions', 'list', '--env', envId], target);
}

export function cloudFunctionsInfoArgs({ envId, names = [], ...target }) {
  const args = ['cloud', 'functions', 'info', '--env', envId];
  if (names.length) args.push('--names', ...names);
  return appendCloudTarget(args, target);
}

export function cloudFunctionsDeployArgs({ envId, names = [], paths = [], remoteNpmInstall = false, ...target }) {
  const args = ['cloud', 'functions', 'deploy', '--env', envId];
  if (remoteNpmInstall) args.push('--remote-npm-install');
  if (names.length) args.push('--names', ...names);
  else if (paths.length) args.push('--paths', ...paths);
  return appendCloudTarget(args, target);
}

export function cloudFunctionsIncDeployArgs({ envId, name = '', funcPath = '', file, ...target }) {
  const args = ['cloud', 'functions', 'inc-deploy', '--env', envId];
  if (name) args.push('--name', name);
  else if (funcPath) args.push('--path', funcPath);
  if (file) args.push('--file', file);
  return appendCloudTarget(args, target);
}

export function cloudFunctionsDownloadArgs({ envId, name, targetPath, ...target }) {
  const args = ['cloud', 'functions', 'download', '--env', envId, '--name', name, '--path', targetPath];
  return appendCloudTarget(args, target);
}

export function formatCommand(cliPath, args) {
  return [cliPath, ...args].map(quoteArgument).join(' ');
}

export function compareVersions(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

function appendCloudTarget(args, { projectPath = '', appid = '', extAppid = '' } = {}) {
  if (projectPath) {
    args.push('--project', projectPath);
  } else if (appid) {
    args.push('--appid', appid);
    if (extAppid) args.push('--ext-appid', extAppid);
  }
  return args;
}

function createInvocation(cliPath, args, platform, env) {
  if (platform === 'win32' && /\.(bat|cmd)$/i.test(cliPath)) {
    return {
      command: env.ComSpec || process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', 'call', cliPath, ...args],
    };
  }
  return { command: cliPath, args };
}

function detectInstalledVersion(cliPath, platform) {
  const cliDir = path.dirname(cliPath);
  const candidates = platform === 'win32'
    ? [
        path.join(cliDir, 'resources', 'app.asar.unpacked', 'package.json'),
        path.join(cliDir, 'code', 'package.nw', 'package.json'),
      ]
    : [
        path.resolve(cliDir, '..', 'Resources', 'app.nw', 'package.json'),
        path.resolve(cliDir, '..', 'Resources', 'package.nw', 'package.json'),
        path.join(cliDir, 'code', 'package.nw', 'package.json'),
      ];
  const candidatesWithText = [
    ...candidates,
    path.join(cliDir, 'version'),
  ];
  for (const candidate of candidatesWithText) {
    try {
      const source = readFileSync(candidate, 'utf8');
      let version = '';
      try {
        version = extractVersion(String(JSON.parse(source).version ?? ''));
      } catch {}
      if (!version && path.basename(candidate) === 'version') {
        version = extractVersion(source);
      }
      if (version) return { version, source: candidate };
    } catch {}
  }
  return null;
}

function extractVersion(output) {
  const matches = output.match(/\d+(?:\.\d+){1,3}/g) ?? [];
  return matches.sort((a, b) => b.length - a.length)[0] ?? '';
}

function quoteArgument(value) {
  const text = String(value);
  if (!/[\s"']/u.test(text)) return text;
  return `"${text.replaceAll('"', '\\"')}"`;
}
