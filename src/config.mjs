import { access } from 'node:fs/promises';
import path from 'node:path';
import { readJsonc } from './json.mjs';

export const DEFAULT_CLI_PATHS = Object.freeze({
  windows: 'D:\\Program Files (x86)\\Tencent\\微信web开发者工具\\cli.bat',
  macos: '/Applications/wechatwebdevtools.app/Contents/MacOS/cli',
});

export const DEFAULT_CONFIG = Object.freeze({
  configVersion: 1,
  minimumCliVersion: '1.06.0',
  cliPath: { windows: '', macos: '' },
  projects: [{ name: 'default', path: '../..', buildDirectory: 'build', searchParents: 5, appids: [] }],
  defaults: {
    action: 'upload',
    description: 'miniprogram update',
    versionTemplate: '{packageVersion}{separator}{date}-{time}',
    loginPolicy: 'remote-only',
    cacheTypes: ['compile'],
    qrSize: 'small',
    autoPreviewType: '',
    lang: '',
    port: null,
    debug: false,
  },
});

const APPID_PATTERN = /^wx[0-9a-f]{16}$/i;
const ACTIONS = new Set([
  'upload',
  'auto-preview',
  'watch-preview',
  'build-npm',
  'reset-fileutils',
  'cache',
  'open',
  'open-other',
  'close',
  'quit',
  'login',
  'islogin',
  'auto',
  'auto-replay',
  'cloud',
]);
const LOGIN_POLICIES = new Set(['always', 'remote-only', 'never']);
const CACHE_TYPES = new Set(['storage', 'file', 'session', 'auth', 'network', 'compile', 'all']);
const QR_SIZES = new Set(['small', 'default']);
const AUTO_PREVIEW_TYPES = new Set(['mobile', 'pc']);
const LANGS = new Set(['zh', 'en']);

export function isValidAppid(value) {
  return typeof value === 'string' && APPID_PATTERN.test(value.trim());
}

export async function loadConfig(configPath) {
  const warnings = [];
  let raw = {};
  let state = 'loaded';
  try {
    await access(configPath);
    raw = await readJsonc(configPath);
  } catch (error) {
    state = error?.code === 'ENOENT' ? 'missing' : 'invalid';
    if (state === 'invalid') {
      warnings.push(`配置文件不可用，将回退项目 appid: ${error.message}`);
    }
  }
  const config = normalizeConfig(raw, warnings, { state });
  return { config, configPath, configDir: path.dirname(configPath), state, warnings };
}

export function normalizeConfig(raw, warnings = [], { state = 'loaded' } = {}) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  if (source.configVersion != null && source.configVersion !== 1) {
    warnings.push(`未知 configVersion: ${source.configVersion}，按版本 1 尝试解析`);
  }

  const legacyAppids = normalizeAppids(source.appids, warnings, 'appids');
  const hasLegacyProject = source.project && typeof source.project === 'object';
  const hasExplicitProjects = Array.isArray(source.projects);

  let projects;
  if (hasExplicitProjects) {
    projects = normalizeProjects(source.projects, warnings, { allowEmpty: true });
  } else if (hasLegacyProject || legacyAppids.length) {
    const legacyProject = source.project ?? {};
    projects = normalizeProjects([{
      name: 'default',
      path: legacyProject.defaultPath ?? DEFAULT_CONFIG.projects[0].path,
      buildDirectory: legacyProject.buildDirectory,
      searchParents: legacyProject.searchParents,
      appids: legacyAppids,
    }], warnings, { allowEmpty: false });
  } else if (state === 'invalid') {
    projects = structuredClone(DEFAULT_CONFIG.projects);
  } else {
    projects = [];
  }

  return {
    configVersion: 1,
    minimumCliVersion: normalizeVersion(source.minimumCliVersion, warnings),
    cliPath: {
      windows: stringOrEmpty(source.cliPath?.windows),
      macos: stringOrEmpty(source.cliPath?.macos),
    },
    projects,
    defaults: {
      action: ACTIONS.has(source.defaults?.action) ? source.defaults.action : DEFAULT_CONFIG.defaults.action,
      description: stringOrDefault(source.defaults?.description, DEFAULT_CONFIG.defaults.description),
      versionTemplate: stringOrDefault(source.defaults?.versionTemplate, DEFAULT_CONFIG.defaults.versionTemplate),
      loginPolicy: LOGIN_POLICIES.has(source.defaults?.loginPolicy)
        ? source.defaults.loginPolicy
        : DEFAULT_CONFIG.defaults.loginPolicy,
      cacheTypes: normalizeCacheTypes(source.defaults?.cacheTypes, warnings),
      qrSize: QR_SIZES.has(source.defaults?.qrSize) ? source.defaults.qrSize : DEFAULT_CONFIG.defaults.qrSize,
      autoPreviewType: AUTO_PREVIEW_TYPES.has(source.defaults?.autoPreviewType) ? source.defaults.autoPreviewType : '',
      lang: LANGS.has(source.defaults?.lang) ? source.defaults.lang : '',
      port: integerInRange(source.defaults?.port, 1, 65535, null),
      debug: Boolean(source.defaults?.debug),
    },
  };
}

export function resolveCliPath(config, env = process.env, platform = process.platform) {
  const system = platform === 'win32' ? 'windows' : 'macos';
  const configured = config.cliPath?.[system]?.trim();
  if (configured) return { path: configured, source: `配置文件 cliPath.${system}` };
  if (env.WX_CLI?.trim()) return { path: env.WX_CLI.trim(), source: '环境变量 WX_CLI' };
  return { path: DEFAULT_CLI_PATHS[system], source: '内置默认' };
}

export function resolveProfilePath(profile, configDir) {
  return path.isAbsolute(profile.path) ? profile.path : path.resolve(configDir, profile.path);
}

export function findProfile(config, name) {
  if (!name) return null;
  return config.projects.find((profile) => profile.name === name) ?? null;
}

function normalizeProjects(rawProjects, warnings, { allowEmpty = true } = {}) {
  const result = [];
  for (let index = 0; index < rawProjects.length; index += 1) {
    const raw = rawProjects[index] && typeof rawProjects[index] === 'object' ? rawProjects[index] : {};
    const name = stringOrDefault(raw.name, `project-${index + 1}`);
    if (result.some((profile) => profile.name === name)) {
      warnings.push(`忽略重复项目 profile: ${name}`);
      continue;
    }
    result.push({
      name,
      path: stringOrDefault(raw.path, DEFAULT_CONFIG.projects[0].path),
      buildDirectory: stringOrDefault(raw.buildDirectory, DEFAULT_CONFIG.projects[0].buildDirectory),
      searchParents: integerInRange(raw.searchParents, 0, 20, DEFAULT_CONFIG.projects[0].searchParents),
      appids: normalizeAppids(raw.appids, warnings, `projects.${name}.appids`),
    });
  }
  if (result.length) return result;
  return allowEmpty ? [] : structuredClone(DEFAULT_CONFIG.projects);
}

function normalizeAppids(value, warnings, label) {
  if (value == null) return [];
  if (!Array.isArray(value)) {
    warnings.push(`${label} 不是数组，将回退项目 appid`);
    return [];
  }
  const result = [];
  for (const raw of value) {
    const appid = String(raw ?? '').trim();
    if (!isValidAppid(appid)) {
      warnings.push(`忽略非法 AppID (${label}): ${appid || '(空值)'}`);
      continue;
    }
    if (!result.includes(appid)) result.push(appid);
  }
  return result;
}

function normalizeCacheTypes(value, warnings) {
  const list = Array.isArray(value) ? value : DEFAULT_CONFIG.defaults.cacheTypes;
  const normalized = [];
  for (const item of list) {
    const type = String(item).trim().toLowerCase().replace('seeion', 'session');
    if (!CACHE_TYPES.has(type)) {
      warnings.push(`忽略未知缓存类型: ${item}`);
      continue;
    }
    if (!normalized.includes(type)) normalized.push(type);
  }
  if (normalized.includes('all')) return ['all'];
  return normalized.length ? normalized : [...DEFAULT_CONFIG.defaults.cacheTypes];
}

function normalizeVersion(value, warnings) {
  const version = stringOrDefault(value, DEFAULT_CONFIG.minimumCliVersion);
  if (!/^\d+(?:\.\d+){1,3}$/.test(version)) {
    warnings.push(`minimumCliVersion 格式无效: ${version}，使用 ${DEFAULT_CONFIG.minimumCliVersion}`);
    return DEFAULT_CONFIG.minimumCliVersion;
  }
  return version;
}

function stringOrEmpty(value) { return typeof value === 'string' ? value.trim() : ''; }
function stringOrDefault(value, fallback) { return typeof value === 'string' && value.trim() ? value.trim() : fallback; }
function integerInRange(value, min, max, fallback) { return Number.isInteger(value) && value >= min && value <= max ? value : fallback; }
