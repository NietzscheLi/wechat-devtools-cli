import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export function defaultHistoryPath(env = process.env) {
  return env.WX_DEVTOOLS_HISTORY || path.join(os.homedir(), '.wechat-devtools-cli', 'history.json');
}

export async function loadHistory(filePath = defaultHistoryPath()) {
  try {
    const value = JSON.parse(await readFile(filePath, 'utf8'));
    return Array.isArray(value.recentProjects) ? value.recentProjects.filter(validEntry).slice(0, 8) : [];
  } catch {
    return [];
  }
}

export async function rememberProject(projectPath, filePath = defaultHistoryPath()) {
  const recent = await loadHistory(filePath);
  const next = [
    { path: projectPath, lastUsed: new Date().toISOString() },
    ...recent.filter((entry) => entry.path !== projectPath),
  ].slice(0, 8);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify({ recentProjects: next }, null, 2)}\n`, 'utf8');
}

function validEntry(entry) {
  return entry && typeof entry.path === 'string' && entry.path.trim();
}
