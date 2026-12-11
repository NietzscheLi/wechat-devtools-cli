import { access, cp, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseJsonc } from './json.mjs';
import { isValidAppid, resolveProfilePath } from './config.mjs';

const IGNORED_SIBLING_DIRS = new Set([
  'scripts',
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  '.vscode',
  '.idea',
  '__pycache__',
]);

const PREFERRED_DIR_ORDER = new Map([
  ['dev', 0],
  ['build', 1],
  ['inspect', 2],
  ['dist', 3],
  ['miniprogram', 4],
]);

/**
 * 自动扫描与 scripts/ 同级的小程序产物目录（含 project.config.json）。
 * 典型布局：<repoRoot>/{build, dev, scripts}/
 * 若 <repoRoot> 自身直接包含 project.config.json，也会一并识别。
 */
export async function discoverSiblingProjects(scriptsDir) {
  const workspaceRoot = path.dirname(path.resolve(scriptsDir));
  const scriptsName = path.basename(path.resolve(scriptsDir)).toLowerCase();
  const discovered = [];

  if (await isFile(path.join(workspaceRoot, 'project.config.json'))) {
    const appid = await readProjectAppid(workspaceRoot).catch(() => '');
    discovered.push({
      name: path.basename(workspaceRoot),
      dirName: '.',
      projectPath: workspaceRoot,
      appid,
      source: 'auto',
    });
  }

  let entries = [];
  try {
    entries = await readdir(workspaceRoot, { withFileTypes: true });
  } catch {
    return discovered;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.')) continue;
    if (entry.name.toLowerCase() === scriptsName || IGNORED_SIBLING_DIRS.has(entry.name)) continue;

    const dirPath = path.join(workspaceRoot, entry.name);
    if (!(await isFile(path.join(dirPath, 'project.config.json')))) continue;

    const appid = await readProjectAppid(dirPath).catch(() => '');
    discovered.push({
      name: entry.name,
      dirName: entry.name,
      projectPath: dirPath,
      appid,
      source: 'auto',
    });
  }

  discovered.sort((a, b) => {
    const rankA = PREFERRED_DIR_ORDER.has(a.dirName) ? PREFERRED_DIR_ORDER.get(a.dirName) : 100;
    const rankB = PREFERRED_DIR_ORDER.has(b.dirName) ? PREFERRED_DIR_ORDER.get(b.dirName) : 100;
    if (rankA !== rankB) return rankA - rankB;
    return a.name.localeCompare(b.name);
  });

  return discovered;
}

/**
 * 自动发现项目 project.config.json 中配置的本地云函数目录（cloudfunctionRoot）。
 */
export async function discoverCloudFunctions(projectPath) {
  try {
    const { value } = await readProjectConfig(projectPath);
    const rootRel = typeof value.cloudfunctionRoot === 'string' ? value.cloudfunctionRoot.trim() : '';
    if (!rootRel) return { root: '', functions: [] };
    const root = path.resolve(projectPath, rootRel);
    const entries = await readdir(root, { withFileTypes: true });
    const functions = entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
    return { root, functions };
  } catch {
    return { root: '', functions: [] };
  }
}

/**
 * 合并“同级自动发现项目”与“upload.config.json 配置项目”：
 * - 同一目录按规范化路径去重；配置项可覆写显示名并提供多 AppID 列表
 * - 自动发现的同级目录无需任何配置即可直接展示
 */
export async function mergeProjectCandidates({ discovered = [], configProjects = [], configDir }) {
  const byKey = new Map();
  const ordered = [];

  for (const item of discovered) {
    const key = pathKey(item.projectPath);
    const entry = {
      name: item.name,
      dirName: item.dirName,
      projectPath: item.projectPath,
      appid: item.appid,
      profile: null,
      source: 'auto',
    };
    byKey.set(key, entry);
    ordered.push(entry);
  }

  for (const profile of configProjects) {
    const base = resolveProfilePath(profile, configDir);
    const resolved = await resolveProjectPath(base, profile.buildDirectory, configDir);
    if (resolved) {
      const key = pathKey(resolved);
      const existing = byKey.get(key);
      if (existing) {
        existing.name = profile.name;
        existing.profile = profile;
        existing.source = 'auto+config';
      } else {
        const appid = await readProjectAppid(resolved).catch(() => '');
        const entry = {
          name: profile.name,
          dirName: path.basename(resolved),
          projectPath: resolved,
          appid,
          profile,
          source: 'config',
        };
        byKey.set(key, entry);
        ordered.push(entry);
      }
    } else {
      ordered.push({
        name: profile.name,
        dirName: profile.buildDirectory || '',
        projectPath: null,
        appid: '',
        profile,
        source: 'config-unresolved',
      });
    }
  }

  return ordered;
}

export async function resolveProjectPath(inputPath, buildDirectory = 'build', baseDirectory = process.cwd()) {
  const root = normalizeUserPath(inputPath, baseDirectory);
  const directConfig = path.join(root, 'project.config.json');
  if (await isFile(directConfig)) return root;

  const buildPath = path.join(root, buildDirectory);
  if (await isFile(path.join(buildPath, 'project.config.json'))) return buildPath;
  return null;
}

export async function searchParentProjects(startPath, buildDirectory = 'build', maxParents = 5, baseDirectory = process.cwd()) {
  let current = normalizeUserPath(startPath, baseDirectory);
  for (let depth = 0; depth <= maxParents; depth += 1) {
    const resolved = await resolveProjectPath(current, buildDirectory);
    if (resolved) return resolved;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

export async function readProjectConfig(projectPath) {
  const configPath = path.join(projectPath, 'project.config.json');
  const source = await readFile(configPath, 'utf8');
  return { configPath, source, value: parseJsonc(source, configPath) };
}

export async function readProjectAppid(projectPath) {
  const { value } = await readProjectConfig(projectPath);
  const appid = String(value.appid ?? '').trim();
  return isValidAppid(appid) ? appid : '';
}

export async function readPackageVersion(projectPath, maxParents = 3) {
  let current = projectPath;
  for (let depth = 0; depth <= maxParents; depth += 1) {
    try {
      const value = JSON.parse(await readFile(path.join(current, 'package.json'), 'utf8'));
      if (typeof value.version === 'string' && value.version.trim()) return value.version.trim();
    } catch {}
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return '';
}

export async function createTemporaryProject(sourceProjectPath, appid) {
  if (!isValidAppid(appid)) throw new Error(`非法 AppID: ${appid}`);

  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'wechat-devtools-'));
  const targetPath = path.join(temporaryRoot, appid);
  try {
    await cp(sourceProjectPath, targetPath, { recursive: true, force: true });
    const { configPath, value } = await readProjectConfig(targetPath);
    value.appid = appid;

    const stagedPath = `${configPath}.tmp-${process.pid}`;
    await writeFile(stagedPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await rm(configPath, { force: true });
    await rename(stagedPath, configPath);

    const writtenAppid = await readProjectAppid(targetPath);
    if (writtenAppid !== appid) throw new Error(`临时项目 appid 回读校验失败: ${writtenAppid || '(空)'}`);

    return {
      path: targetPath,
      root: temporaryRoot,
      appid,
      async cleanup() {
        await removeTemporaryRoot(temporaryRoot);
      },
    };
  } catch (error) {
    await removeTemporaryRoot(temporaryRoot).catch(() => {});
    throw error;
  }
}

export async function cleanupStaleTemporaryProjects({ minimumAgeMs = 60 * 60 * 1000 } = {}) {
  const root = os.tmpdir();
  const removed = [];
  const failed = [];
  let entries = [];
  try { entries = await readdir(root, { withFileTypes: true }); }
  catch { return { removed, failed }; }

  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('wechat-devtools-')) continue;
    const target = path.join(root, entry.name);
    try {
      const metadata = await stat(target);
      if (Date.now() - metadata.mtimeMs < minimumAgeMs) continue;
      await rm(target, { recursive: true, force: true, maxRetries: 6, retryDelay: 500 });
      removed.push(target);
    } catch (error) {
      failed.push({ path: target, message: error.message });
    }
  }
  return { removed, failed };
}

export function normalizeUserPath(value, baseDirectory = process.cwd()) {
  const unquoted = String(value ?? '').trim().replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, '$1$2');
  const expanded = expandHome(unquoted);
  return path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(baseDirectory, expanded);
}

export function expandHome(value) {
  if (value === '~') return os.homedir();
  if (value.startsWith(`~${path.sep}`) || value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

export function pathKey(filePath) {
  const normalized = path.normalize(path.resolve(filePath));
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

async function removeTemporaryRoot(temporaryRoot) {
  const options = {
    recursive: true,
    force: true,
    maxRetries: process.platform === 'win32' ? 12 : 3,
    retryDelay: 500,
  };
  try {
    await rm(temporaryRoot, options);
    return;
  } catch (error) {
    if (process.platform !== 'win32' || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw error;
  }

  // Windows/IDE 文件监听可能短暂锁住原目录；先改名解除原路径占用，再删除墓碑目录。
  const tombstone = `${temporaryRoot}-delete-${process.pid}-${Date.now()}`;
  await rename(temporaryRoot, tombstone);
  await rm(tombstone, options);
}

async function isFile(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}
