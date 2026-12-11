import { createHash } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const IGNORED_NAMES = new Set([
  '.DS_Store',
  '.git',
  '.codegraph',
  'node_modules',
  'project.private.config.json',
]);

/**
 * 为构建产物目录生成内容指纹，用于确认某张预览二维码对应哪一版产物。
 */
export function fingerprintDirectory(rootPath) {
  const root = path.resolve(rootPath);
  const signatures = [];
  let fileCount = 0;
  let totalBytes = 0;
  let latestMtimeMs = 0;
  let latestFile = '';

  walk(root, '');
  signatures.sort();

  return {
    hash: createHash('sha1').update(signatures.join('\n')).digest('hex'),
    fileCount,
    totalBytes,
    latestMtime: latestMtimeMs ? new Date(latestMtimeMs) : null,
    latestFile,
  };

  function walk(directory, relativeDirectory) {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (IGNORED_NAMES.has(entry.name)) continue;
      const relativePath = relativeDirectory ? path.join(relativeDirectory, entry.name) : entry.name;
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, relativePath);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const metadata = statSync(fullPath);
        fileCount += 1;
        totalBytes += metadata.size;
        if (metadata.mtimeMs > latestMtimeMs) {
          latestMtimeMs = metadata.mtimeMs;
          latestFile = relativePath;
        }
        signatures.push(`${relativePath}:${metadata.size}:${metadata.mtimeMs}`);
      } catch {
        // 构建期间文件可能被临时替换，跳过即可，下一轮会重新统计。
      }
    }
  }
}

export function shortFingerprint(hash) {
  return String(hash ?? '').slice(0, 12);
}
