import { readdirSync, statSync, watch } from 'node:fs';
import path from 'node:path';

const IGNORED_NAMES = new Set([
  '.DS_Store',
  '.git',
  '.codegraph',
  'node_modules',
  'project.private.config.json',
]);

/**
 * 监听项目目录。文件系统事件只负责唤醒扫描；只有目录签名实际变化才回调，
 * 因此 Windows 的过期事件或重复事件不会触发无意义的预览。
 */
export function watchProjectDirectory(rootPath, {
  settleMs = 700,
  pollIntervalMs = 400,
  onReady,
  onChange,
  onError,
} = {}) {
  const root = path.resolve(rootPath);
  let baseline = snapshot(root);
  let timer = null;
  let pollTimer = null;
  let closed = false;
  let watcher = null;
  let scanning = false;
  let wakeScan = false;

  onReady?.();

  const requestScan = () => {
    if (closed || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void settleAndNotify();
    }, settleMs);
  };

  if (process.platform === 'win32') {
    try {
      watcher = watch(root, { recursive: true }, requestScan);
      watcher.on('error', handleWatchError);
    } catch (error) {
      handleWatchError(error);
    }
  } else {
    startPolling();
  }

  function handleWatchError(error) {
    if (closed) return;
    onError?.(error);
    watcher?.close();
    watcher = null;
    startPolling();
  }

  function startPolling() {
    if (closed || pollTimer) return;
    pollTimer = setInterval(() => void settleAndNotify(), pollIntervalMs);
  }

  async function settleAndNotify() {
    if (closed) return;
    if (scanning) {
      wakeScan = true;
      return;
    }
    scanning = true;
    try {
      let changedPaths = [];
      for (let attempt = 0; attempt < 10 && !closed; attempt += 1) {
        const before = snapshot(root);
        const initial = changesBetween(baseline, before);
        await delay(settleMs);
        const after = snapshot(root);
        changedPaths = changesBetween(before, after);
        if (!changedPaths.length) {
          changedPaths = initial;
          baseline = after;
          break;
        }
        baseline = after;
      }
      if (changedPaths.length && !closed) onChange?.({ paths: changedPaths });
    } catch (error) {
      onError?.(error);
    } finally {
      scanning = false;
      if (wakeScan && !closed) {
        wakeScan = false;
        requestScan();
      }
    }
  }

  return {
    root,
    close() {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      if (pollTimer) clearInterval(pollTimer);
      timer = null;
      pollTimer = null;
      watcher?.close();
      watcher = null;
    },
  };
}

function changesBetween(previous, current) {
  const changed = [];
  for (const [filePath, signature] of current) {
    if (previous.get(filePath) !== signature) changed.push(filePath);
  }
  for (const filePath of previous.keys()) {
    if (!current.has(filePath)) changed.push(filePath);
  }
  return changed;
}

function isIgnored(relativePath) {
  if (!relativePath) return false;
  return relativePath
    .split(/[\\/]/)
    .some((segment) => IGNORED_NAMES.has(segment));
}

function snapshot(root) {
  const result = new Map();
  walk(root, '');
  return result;

  function walk(directory, relativeDirectory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const relativePath = relativeDirectory ? path.join(relativeDirectory, entry.name) : entry.name;
      if (isIgnored(relativePath)) continue;
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, relativePath);
      } else if (entry.isFile()) {
        const metadata = statSync(fullPath);
        result.set(relativePath, `${metadata.mtimeMs}:${metadata.ctimeMs}:${metadata.size}`);
      }
    }
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
