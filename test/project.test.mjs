import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createTemporaryProject,
  discoverSiblingProjects,
  mergeProjectCandidates,
  normalizeUserPath,
  readProjectAppid,
  resolveProjectPath,
} from '../src/project.mjs';

test('项目发现支持根目录/build、直接目录和带引号路径', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wx-project-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const build = path.join(root, 'build');
  await mkdir(build);
  await writeFile(path.join(build, 'project.config.json'), '{"appid":"wx0038dc54f33137df"}');
  assert.equal(await resolveProjectPath(root, 'build'), build);
  assert.equal(await resolveProjectPath(build, 'build'), build);
  assert.equal(normalizeUserPath(`"${root}"`), root);
});

test('同级目录自动发现会扫描 dev/build 并忽略 scripts 与 node_modules，且与配置合并去重', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wx-sibling-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const scriptsDir = path.join(root, 'scripts');
  const devDir = path.join(root, 'dev');
  const buildDir = path.join(root, 'build');
  const nodeModulesDir = path.join(root, 'node_modules');
  const hiddenDir = path.join(root, '.cache');
  const emptyDir = path.join(root, 'docs');

  await Promise.all([
    mkdir(scriptsDir),
    mkdir(devDir),
    mkdir(buildDir),
    mkdir(nodeModulesDir),
    mkdir(hiddenDir),
    mkdir(emptyDir),
  ]);

  await writeFile(path.join(devDir, 'project.config.json'), '{"appid":"wx18c39f87426c9708"}');
  await writeFile(path.join(buildDir, 'project.config.json'), '{"appid":"wx18c39f87426c9708"}');
  await writeFile(path.join(nodeModulesDir, 'project.config.json'), '{"appid":"wx1417dada26fd0e20"}');
  await writeFile(path.join(hiddenDir, 'project.config.json'), '{"appid":"wx1417dada26fd0e20"}');
  await writeFile(path.join(scriptsDir, 'project.config.json'), '{"appid":"wx1417dada26fd0e20"}');

  const discovered = await discoverSiblingProjects(scriptsDir);
  assert.deepEqual(discovered.map((d) => d.name), ['dev', 'build']);
  assert.equal(discovered[0].appid, 'wx18c39f87426c9708');
  assert.equal(discovered[1].projectPath, buildDir);

  const merged = await mergeProjectCandidates({
    discovered,
    configProjects: [
      { name: 'interphone-build', path: '..', buildDirectory: 'build', searchParents: 5, appids: ['wx1417dada26fd0e20'] },
    ],
    configDir: scriptsDir,
  });

  assert.equal(merged.length, 2);
  assert.equal(merged[0].name, 'dev');
  assert.equal(merged[0].source, 'auto');
  assert.equal(merged[1].name, 'interphone-build');
  assert.equal(merged[1].source, 'auto+config');
  assert.deepEqual(merged[1].profile.appids, ['wx1417dada26fd0e20']);
});

test('临时项目改写 appid 并在 cleanup 后消失', async (t) => {
  const source = await mkdtemp(path.join(os.tmpdir(), 'wx-project-source-'));
  t.after(() => rm(source, { recursive: true, force: true }));
  await writeFile(path.join(source, 'project.config.json'), `{
    // JSONC comment
    "appid": "wx0038dc54f33137df",
    "setting": { "es6": true, },
  }`);
  await writeFile(path.join(source, 'app.js'), 'App({})');

  const temporary = await createTemporaryProject(source, 'wx1417dada26fd0e20');
  assert.equal(await readProjectAppid(temporary.path), 'wx1417dada26fd0e20');
  await access(path.join(temporary.path, 'app.js'));
  await temporary.cleanup();
  await assert.rejects(access(temporary.root));
});
