#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseJsonc } from '../src/json.mjs';
import { findProfile, isValidAppid, loadConfig, resolveCliPath, resolveProfilePath } from '../src/config.mjs';
import {
  cleanupStaleTemporaryProjects,
  createTemporaryProject,
  discoverSiblingProjects,
  mergeProjectCandidates,
  normalizeUserPath,
  pathKey,
  readPackageVersion,
  readProjectAppid,
  resolveProjectPath,
  searchParentProjects,
} from '../src/project.mjs';
import { loadHistory, rememberProject } from '../src/history.mjs';
import { watchProjectDirectory } from '../src/watcher.mjs';
import { fingerprintDirectory, shortFingerprint } from '../src/fingerprint.mjs';
import {
  assertCliExists,
  assertMinimumVersion,
  cacheArgs,
  closeProjectArgs,
  detectCliVersion,
  ensureLogin,
  formatCommand,
  previewArgs,
  resetFileutilsArgs,
  resolveCacheTokens,
  runCli,
  shouldCheckLogin,
  uploadArgs,
} from '../src/devtools-cli.mjs';
import { PromptCancelledError, PromptSession, banner, fail, hr, info, ok, section, warn } from '../src/prompts.mjs';

const binDir = path.dirname(fileURLToPath(import.meta.url));
const scriptsDir = path.resolve(binDir, '..');
const cacheChoices = [
  { label: '编译缓存 (compile)', value: 'compile', hint: '推荐' },
  { label: '数据缓存 (storage)', value: 'storage' },
  { label: '文件缓存 (file)', value: 'file' },
  { label: '网络缓存 (network)', value: 'network' },
  { label: '授权数据 (auth)', value: 'auth' },
  { label: '登录态 (session)', value: 'session', hint: '清除后需重新扫码' },
];

const SUBCOMMAND_ACTIONS = new Set([
  'upload',
  'preview',
  'watch-preview',
  'watch',
  'reset',
  'reset-fileutils',
  'cache',
]);

let requestedResultJson = '';
let resultWritten = false;

main().catch(async (error) => {
  if (error instanceof PromptCancelledError) {
    warn('已取消操作');
    return;
  }
  fail(error.stack && process.env.DEBUG ? error.stack : error.message);
  if (requestedResultJson && !resultWritten) {
    await writeResultJson(requestedResultJson, {
      schemaVersion: 1,
      timestamp: new Date().toISOString(),
      status: 'failed-before-completion',
      error: error.message,
    }).catch(() => {});
  }
  process.exitCode = 1;
});

async function main() {
  assertNodeVersion();
  const args = parseArguments(process.argv.slice(2));
  requestedResultJson = args.resultJson || '';
  if (args.help) return printHelp();

  const configPath = path.resolve(args.config || process.env.WX_UPLOAD_CONFIG || path.join(scriptsDir, 'config', 'upload.config.json'));
  const loaded = await loadConfig(configPath);
  const { config } = loaded;
  const cli = resolveCliPath(config);

  banner('微信小程序 CLI 助手');
  for (const message of loaded.warnings) warn(message);
  info(`CLI : ${cli.path} (${cli.source})`);

  // 启动阶段只检查路径，不调用 CLI，避免用户尚未决定操作时唤醒开发者工具。
  await assertCliExists(cli.path);
  const staleCleanup = await cleanupStaleTemporaryProjects();
  if (staleCleanup.removed.length) info(`已清理 ${staleCleanup.removed.length} 个过期临时目录`);
  for (const item of staleCleanup.failed) warn(`过期临时目录仍被占用: ${item.path}`);

  const discovered = await discoverSiblingProjects(scriptsDir);
  const candidates = await mergeProjectCandidates({
    discovered,
    configProjects: config.projects,
    configDir: loaded.configDir,
  });

  const interactiveSubcommand = Boolean(args.subcommand && process.stdin.isTTY && !args.dryRun && !args.resultJson);
  const interactiveLoop = !args.action;
  const usePrompts = interactiveLoop || interactiveSubcommand;
  const sessionState = { versionChecked: '', loggedIn: false };

  let prompts = null;
  try {
    prompts = usePrompts ? new PromptSession() : null;

    if (!interactiveLoop) {
      const action = normalizeAction(args.action);
      const selection = await resolveInitialProject({
        args,
        config,
        configDir: loaded.configDir,
        candidates,
        prompts: interactiveSubcommand ? prompts : null,
      });
      if (!selection) {
        warn('未选择项目，已退出');
        return;
      }
      const plan = interactiveSubcommand
        ? await buildInteractivePlanForAction({ action, selection, args, config, cli, prompts })
        : await buildNonInteractivePlan({ action, selection, args, config, cli, loaded });
      if (!plan) {
        warn('已取消操作');
        return;
      }
      await runSinglePlan({ plan, args, config, cli, prompts, sessionState, isLoop: false });
      return;
    }

    // 交互主循环：先锁定项目，再在主菜单反复执行操作。
    let currentSelection = await resolveInitialProject({
      args,
      config,
      configDir: loaded.configDir,
      candidates,
      prompts,
    });
    if (!currentSelection) {
      warn('未选择项目，已退出');
      return;
    }

    let lastAction = config.defaults.action;
    while (true) {
      const currentAppid = currentSelection.appid || await readProjectAppid(currentSelection.projectPath).catch(() => '');
      currentSelection.appid = currentAppid;
      printContextHeader(currentSelection);

      const actionChoices = [
        { label: '上传代码', value: 'upload', hint: '构建产物上传至微信后台' },
        { label: '自动预览', value: 'watch-preview', hint: '监听文件变化自动生成二维码' },
        { label: '重建文件监听', value: 'reset-fileutils', hint: 'reset-fileutils' },
        { label: '清除工具缓存', value: 'cache', hint: '默认清除编译缓存' },
        { label: '切换项目', value: '__switch__', hint: currentSelection.name },
        { label: '退出', value: '__exit__' },
      ];

      const action = await prompts.select('选择操作', actionChoices, {
        defaultIndex: actionIndex(lastAction),
        allowCancel: true,
        cancelValue: '__exit__',
      });

      if (action === '__exit__' || action === null) {
        info('已退出');
        return;
      }

      if (action === '__switch__') {
        const refreshed = await mergeProjectCandidates({
          discovered: await discoverSiblingProjects(scriptsDir),
          configProjects: config.projects,
          configDir: loaded.configDir,
        });
        const switched = await promptSelectProject({
          candidates: refreshed,
          config,
          configDir: loaded.configDir,
          prompts,
          currentPath: currentSelection.projectPath,
          allowCancel: true,
        });
        if (switched) currentSelection = switched;
        continue;
      }

      lastAction = action;
      const plan = await buildInteractivePlanForAction({
        action,
        selection: currentSelection,
        args,
        config,
        cli,
        prompts,
      });
      if (!plan) continue;

      await runSinglePlan({ plan, args, config, cli, prompts, sessionState, isLoop: true });
    }
  } finally {
    prompts?.close();
  }
}

async function runSinglePlan({ plan, args, config, cli, prompts, sessionState, isLoop }) {
  const startedAt = Date.now();
  await rememberProject(plan.projectPath).catch((error) => warn(`最近项目记录失败: ${error.message}`));

  if (!sessionState.versionChecked) {
    const detected = detectCliVersion(cli.path);
    assertMinimumVersion(detected.version, config.minimumCliVersion);
    sessionState.versionChecked = detected.version;
    ok(`CLI 版本 ${detected.version}（最低要求 ${config.minimumCliVersion}）`);
  }

  if (plan.dryRun || args.dryRun) {
    printPlannedCommands(plan);
    ok('dry-run 完成：未创建临时目录、未修改任何文件');
    const result = makeResult(plan, [], [], [], Date.now() - startedAt, true);
    await writeResultJson(args.resultJson, result);
    return;
  }

  if (shouldCheckLogin(plan.action, plan.loginPolicy) && !sessionState.loggedIn) {
    await ensureLoginWithRetry(cli.path, prompts);
    sessionState.loggedIn = true;
  }

  let outcome = await executePlan(plan, args);

  // 清除 session/all 缓存后，重置会话登录态标记。
  if (plan.action === 'cache' && (plan.cacheTypes.includes('all') || plan.cacheTypes.includes('session'))) {
    sessionState.loggedIn = false;
  }

  if (prompts && outcome.failures.length && plan.action === 'upload') {
    outcome = await retryFailedTargets(plan, outcome, prompts);
  }

  hr();
  for (const target of outcome.successes) ok(`${target} 成功`);
  for (const item of outcome.failures) fail(`${item.target}: ${item.message}`);
  for (const message of outcome.warnings) warn(message);

  const finalResult = makeResult(plan, outcome.successes, outcome.failures, outcome.warnings, Date.now() - startedAt, false);
  await writeResultJson(args.resultJson, finalResult);

  if (!outcome.failures.length && plan.action !== 'watch-preview') {
    ok(`操作完成（耗时 ${formatDuration(Date.now() - startedAt)}）`);
  }
  if (!isLoop && outcome.failures.length) {
    throw new Error(`${outcome.failures.length} 个操作失败`);
  }
}

function printContextHeader(selection) {
  hr();
  const appidText = selection.appid ? `[${selection.appid}]` : '[无有效 appid]';
  info(`当前项目: ${selection.name} ${appidText}  ${selection.projectPath}`);
}

async function resolveInitialProject({ args, config, configDir, candidates, prompts }) {
  if (args.project) {
    const projectPath = await resolveRequiredProject(args.project, args.buildDirectory || 'build', process.cwd());
    const profile = await matchProfileByProject(config.projects, projectPath, configDir);
    const appid = await readProjectAppid(projectPath).catch(() => '');
    return { name: profile?.name || path.basename(projectPath), projectPath, profile, appid };
  }

  if (args.profile) {
    const profile = findProfile(config, args.profile);
    if (profile) {
      const projectPath = await resolveRequiredProject(resolveProfilePath(profile, configDir), profile.buildDirectory, configDir);
      const appid = await readProjectAppid(projectPath).catch(() => '');
      return { name: profile.name, projectPath, profile, appid };
    }
    const autoMatched = candidates.find((item) => item.name === args.profile || item.dirName === args.profile);
    if (autoMatched?.projectPath) {
      return {
        name: autoMatched.name,
        projectPath: autoMatched.projectPath,
        profile: autoMatched.profile,
        appid: autoMatched.appid,
      };
    }
    throw new Error(`未找到项目 profile: ${args.profile}`);
  }

  const validCandidates = candidates.filter((item) => Boolean(item.projectPath));

  if (!prompts) {
    if (validCandidates.length) {
      const first = validCandidates[0];
      return { name: first.name, projectPath: first.projectPath, profile: first.profile, appid: first.appid };
    }
    if (config.projects.length) {
      const profile = config.projects[0];
      const projectPath = await resolveRequiredProject(resolveProfilePath(profile, configDir), profile.buildDirectory, configDir);
      const appid = await readProjectAppid(projectPath).catch(() => '');
      return { name: profile.name, projectPath, profile, appid };
    }
    const cwdProject = await resolveRequiredProject(process.cwd(), args.buildDirectory || 'build', process.cwd());
    const appid = await readProjectAppid(cwdProject).catch(() => '');
    return { name: path.basename(cwdProject), projectPath: cwdProject, profile: null, appid };
  }

  // 只有一个同级/配置项目时直接自动锁定，省去一次选择。
  if (validCandidates.length === 1) {
    const only = validCandidates[0];
    ok(`已自动锁定项目: ${only.name}${only.appid ? ` (${only.appid})` : ''}  ${only.projectPath}`);
    return { name: only.name, projectPath: only.projectPath, profile: only.profile, appid: only.appid };
  }

  return promptSelectProject({ candidates, config, configDir, prompts, currentPath: '', allowCancel: false });
}

async function promptSelectProject({ candidates, config, configDir, prompts, currentPath, allowCancel }) {
  const choices = [];
  for (const item of candidates) {
    if (!item.projectPath && item.source === 'config-unresolved') {
      choices.push({
        label: item.name,
        hint: '配置路径未找到，选择后可向上搜索',
        value: { kind: 'unresolved-profile', profile: item.profile },
      });
      continue;
    }
    const tag = item.appid || '无 appid';
    const extra = item.profile?.appids?.length > 1 ? ` · ${item.profile.appids.length} 个目标 AppID` : '';
    choices.push({
      label: item.name,
      hint: `${tag}${extra}  (${item.projectPath})`,
      value: { kind: 'ready', candidate: item },
    });
  }

  choices.push({
    label: '其他项目（最近历史 / 当前目录 / 手动输入）',
    value: { kind: 'other' },
  });

  let defaultIndex = 0;
  if (currentPath) {
    const idx = choices.findIndex((c) => c.value.kind === 'ready' && pathKey(c.value.candidate.projectPath) === pathKey(currentPath));
    if (idx >= 0) defaultIndex = idx;
  }

  const picked = await prompts.select('选择项目', choices, { defaultIndex, allowCancel, cancelValue: null });
  if (!picked) return null;

  if (picked.kind === 'ready') {
    const item = picked.candidate;
    return { name: item.name, projectPath: item.projectPath, profile: item.profile, appid: item.appid };
  }

  if (picked.kind === 'unresolved-profile') {
    const base = resolveProfilePath(picked.profile, configDir);
    const projectPath = await resolveOrSearchInteractive(base, picked.profile, prompts, configDir);
    if (!projectPath) return promptSelectProject({ candidates, config, configDir, prompts, currentPath, allowCancel });
    const appid = await readProjectAppid(projectPath).catch(() => '');
    return { name: picked.profile.name, projectPath, profile: picked.profile, appid };
  }

  return promptOtherProject({ candidates, config, configDir, prompts, currentPath });
}

async function promptOtherProject({ candidates, config, configDir, prompts, currentPath }) {
  const recent = await loadHistory();
  const knownKeys = new Set(candidates.filter((c) => c.projectPath).map((c) => pathKey(c.projectPath)));
  const choices = [];

  for (const entry of recent.slice(0, 8)) {
    if (!knownKeys.has(pathKey(entry.path))) {
      choices.push({ label: `最近项目: ${entry.path}`, value: { kind: 'path', path: entry.path } });
    }
  }
  choices.push({ label: `当前目录: ${process.cwd()}`, value: { kind: 'path', path: process.cwd() } });
  choices.push({ label: '手动输入项目路径', value: { kind: 'manual' } });

  const selected = await prompts.select('选择其他项目', choices, { allowCancel: true, cancelValue: null });
  if (!selected) return null;

  if (selected.kind === 'path') {
    const projectPath = await resolveOrSearchInteractive(selected.path, { buildDirectory: 'build', searchParents: 5 }, prompts, process.cwd());
    if (!projectPath) return promptOtherProject({ candidates, config, configDir, prompts, currentPath });
    const profile = await matchProfileByProject(config.projects, projectPath, configDir);
    const appid = await readProjectAppid(projectPath).catch(() => '');
    return { name: profile?.name || path.basename(projectPath), projectPath, profile, appid };
  }

  while (true) {
    const raw = await prompts.ask('项目路径（支持 ~、引号、相对路径）', currentPath || process.cwd());
    const projectPath = await resolveOrSearchInteractive(raw, { buildDirectory: 'build', searchParents: 5 }, prompts, process.cwd());
    if (projectPath) {
      const profile = await matchProfileByProject(config.projects, projectPath, configDir);
      const appid = await readProjectAppid(projectPath).catch(() => '');
      return { name: profile?.name || path.basename(projectPath), projectPath, profile, appid };
    }
  }
}

async function buildNonInteractivePlan({ action, selection, args, config, cli, loaded }) {
  const projectAppid = selection.appid || await readProjectAppid(selection.projectPath).catch(() => '');
  const packageVersion = await readPackageVersion(selection.projectPath);
  const profileAppids = selection.profile?.appids ?? [];
  const plan = basePlan({ action, projectPath: selection.projectPath, projectAppid, cli, config, profile: selection.profile, projectName: selection.name });
  plan.dryRun = Boolean(args.dryRun);

  if (action === 'upload' || action === 'watch-preview') {
    if (!projectAppid && !profileAppids.length && !args.appids?.length && !args.customAppid) {
      throw new Error(`${action} 需要有效 appid，但项目配置与 profile 均未提供`);
    }
  }

  if (action === 'upload') {
    plan.targets = args.appids?.length ? validateAppids(args.appids) : profileAppids.length ? profileAppids : [projectAppid];
    const generated = renderVersion(config.defaults.versionTemplate, packageVersion);
    plan.version = args.version || generated;
    plan.description = args.description || config.defaults.description;
    plan.infoOutput = args.infoOutput || '';
  } else if (action === 'watch-preview') {
    plan.targets = [args.customAppid ? validateAppids([args.customAppid])[0] : projectAppid || profileAppids[0]];
    plan.compileCondition = validateCompileCondition(args.compileCondition || '');
    plan.infoOutput = args.infoOutput || '';
  } else if (action === 'cache') {
    const requested = args.cacheTypes?.length ? normalizeCacheTypes(args.cacheTypes) : config.defaults.cacheTypes;
    plan.cacheTypes = requested;
    if (plan.cacheTypes.length === cacheChoices.length) plan.cacheTypes = ['all'];
  }

  printPlan(plan, loaded);
  printPlannedCommands(plan);
  return plan;
}

async function buildInteractivePlanForAction({ action, selection, args, config, cli, prompts }) {
  const projectAppid = selection.appid || await readProjectAppid(selection.projectPath).catch(() => '');
  const packageVersion = await readPackageVersion(selection.projectPath);
  const profileAppids = selection.profile?.appids ?? [];
  const plan = basePlan({
    action,
    projectPath: selection.projectPath,
    projectAppid,
    cli,
    config,
    profile: selection.profile,
    projectName: selection.name,
  });

  if (action === 'upload' || action === 'watch-preview') {
    if (!projectAppid && !profileAppids.length && !args.appids?.length && !args.customAppid) {
      fail(`${actionLabel(action)} 需要有效 appid，但当前项目与配置均未提供`);
      return null;
    }
  }

  if (action === 'reset-fileutils') {
    // 安全本地操作：选中即执行，不再二次确认。
    return plan;
  }

  if (action === 'cache') {
    const defaultTypes = args.cacheTypes?.length ? normalizeCacheTypes(args.cacheTypes) : config.defaults.cacheTypes;
    const selected = await prompts.multiSelect('选择要清除的缓存类型', cacheChoices, {
      defaultValues: defaultTypes.includes('all') ? cacheChoices.map((c) => c.value) : defaultTypes,
      allowCancel: true,
      cancelValue: null,
    });
    if (!selected) return null;
    plan.cacheTypes = selected.length === cacheChoices.length ? ['all'] : selected;
    if (plan.cacheTypes.includes('all') || plan.cacheTypes.includes('session')) {
      const confirmed = await prompts.confirm('包含登录态，清除后需重新扫码，确认继续？', false);
      if (!confirmed) return null;
    }
    return plan;
  }

  if (action === 'watch-preview') {
    const unique = [...new Set([...profileAppids, ...(projectAppid ? [projectAppid] : [])])];
    if (args.customAppid) {
      plan.targets = validateAppids([args.customAppid]);
    } else if (unique.length === 1) {
      plan.targets = unique;
    } else {
      const choices = unique.map((appid) => ({
        label: appid,
        hint: appid === projectAppid ? '项目默认' : '',
        value: appid,
      }));
      const target = await prompts.select('选择预览 AppID', choices, {
        defaultIndex: Math.max(0, unique.indexOf(projectAppid)),
        allowCancel: true,
        cancelValue: null,
      });
      if (!target) return null;
      plan.targets = [target];
    }
    plan.compileCondition = validateCompileCondition(args.compileCondition || '');
    plan.infoOutput = args.infoOutput || '';
    return plan;
  }

  if (action === 'upload') {
    const candidates = args.appids?.length
      ? validateAppids(args.appids)
      : profileAppids.length
        ? profileAppids
        : [projectAppid];

    if (candidates.length > 1) {
      const defaultSelected = [candidates.includes(projectAppid) ? projectAppid : candidates[0]];
      const picked = await prompts.multiSelect(
        '选择上传目标 AppID',
        candidates.map((appid) => ({
          label: appid,
          hint: appid === projectAppid ? '项目默认（直传）' : '临时副本改写',
          value: appid,
        })),
        { defaultValues: defaultSelected, allowCancel: true, cancelValue: null },
      );
      if (!picked) return null;
      plan.targets = picked;
    } else {
      plan.targets = candidates;
    }

    const generated = renderVersion(config.defaults.versionTemplate, packageVersion);
    plan.version = args.version || await prompts.ask('版本号', generated);
    plan.description = args.description || await prompts.ask('版本描述', config.defaults.description);
    plan.infoOutput = args.infoOutput || '';

    const modeHint = plan.targets.every((appid) => !needsTemporaryProject(plan, appid)) ? '直传原目录' : '按需临时副本';
    info(`上传摘要: ${selection.name} -> ${plan.targets.join(', ')} | v${plan.version} | ${plan.description} (${modeHint})`);
    const confirmed = await prompts.confirm('确认开始上传？', true);
    return confirmed ? plan : null;
  }

  return plan;
}

async function matchProfileByProject(profiles, projectPath, configDir) {
  for (const profile of profiles) {
    const candidate = await resolveProjectPath(resolveProfilePath(profile, configDir), profile.buildDirectory, configDir);
    if (candidate && pathKey(candidate) === pathKey(projectPath)) return profile;
  }
  return null;
}

async function resolveOrSearchInteractive(rawPath, profile, prompts, baseDirectory) {
  const normalized = normalizeUserPath(rawPath, baseDirectory);
  const direct = await resolveProjectPath(normalized, profile.buildDirectory, baseDirectory);
  if (direct) {
    ok(`项目: ${direct}`);
    return direct;
  }
  warn(`未找到 project.config.json: ${normalized}`);
  if (await prompts.confirm(`向上搜索最多 ${profile.searchParents} 级？`, true)) {
    const found = await searchParentProjects(normalized, profile.buildDirectory, profile.searchParents, baseDirectory);
    if (found) {
      ok(`已定位项目: ${found}`);
      return found;
    }
    warn('向上搜索未找到项目');
  }
  return null;
}

async function resolveRequiredProject(rawPath, buildDirectory, baseDirectory) {
  const normalized = normalizeUserPath(rawPath, baseDirectory);
  const resolved = await resolveProjectPath(normalized, buildDirectory, baseDirectory);
  if (!resolved) throw new Error(`项目目录无效: ${normalized}（需包含 project.config.json 或 ${buildDirectory}/project.config.json）`);
  return resolved;
}

function basePlan({ action, projectPath, projectAppid, cli, config, profile, projectName }) {
  return {
    action,
    actionLabel: actionLabel(action),
    projectName: projectName || profile?.name || path.basename(projectPath),
    projectPath,
    profileName: profile?.name || '',
    projectAppid,
    cli,
    loginPolicy: config.defaults.loginPolicy,
    targets: [],
    version: '',
    description: '',
    compileCondition: '',
    cacheTypes: [],
    infoOutput: '',
    dryRun: false,
  };
}

function needsTemporaryProject(plan, appid) {
  if (!plan.projectAppid) return true;
  return plan.projectAppid.toLowerCase() !== String(appid).toLowerCase();
}

function printPlan(plan, loaded) {
  hr();
  section('执行计划');
  info(`操作       : ${plan.actionLabel} (${plan.action})`);
  info(`项目       : ${plan.projectPath}`);
  if (plan.profileName) info(`profile    : ${plan.profileName}`);
  info(`项目 appid : ${plan.projectAppid || '不要求/无有效值'}`);
  if (plan.targets.length) info(`目标       : ${plan.targets.join(', ')}`);
  if (plan.version) info(`版本       : ${plan.version}`);
  if (plan.description) info(`描述       : ${plan.description}`);
  if (plan.compileCondition) info(`编译条件   : ${plan.compileCondition}`);
  if (plan.action === 'watch-preview') info(`监听目录   : ${plan.projectPath}`);
  if (plan.cacheTypes.length) info(`缓存类型   : ${plan.cacheTypes.join(', ')}`);
  if (plan.infoOutput) {
    for (const target of plan.targets) info(`结果文件   : ${targetInfoOutput(plan.infoOutput, target, plan.targets.length)}`);
  }
  info(`登录策略   : ${localizedLoginPolicy(plan.loginPolicy)}`);
  if (loaded?.state === 'invalid' || loaded?.warnings?.length) warn('本次计划包含配置回退/修正，请重点核对实际目标');
  hr();
}

function printPlannedCommands(plan) {
  section('命令预览');
  for (const command of plannedCommands(plan)) info(formatCommand(plan.cli.path, command));
}

function plannedCommands(plan) {
  if (plan.action === 'upload') {
    return plan.targets.map((appid) => uploadArgs({
      projectPath: needsTemporaryProject(plan, appid) ? `<临时项目:${appid}>` : plan.projectPath,
      version: plan.version,
      description: plan.description,
      infoOutput: targetInfoOutput(plan.infoOutput, appid, plan.targets.length),
    }));
  }
  if (plan.action === 'watch-preview') {
    const appid = plan.targets[0];
    return [previewArgs({
      projectPath: plan.projectPath,
      compileCondition: plan.compileCondition,
      infoOutput: targetInfoOutput(plan.infoOutput, appid, 1),
    })];
  }
  if (plan.action === 'reset-fileutils') return [resetFileutilsArgs(plan.projectPath)];
  return (plan.cacheTypes.includes('all') ? ['all'] : plan.cacheTypes).map((type) => cacheArgs(plan.projectPath, type));
}

async function ensureLoginWithRetry(cliPath, prompts) {
  while (true) {
    try {
      const login = ensureLogin(cliPath, { qrFormat: 'terminal' });
      ok(login.performedLogin ? '扫码登录成功' : '微信开发者工具已登录');
      return;
    } catch (error) {
      fail(error.message);
      if (!prompts) throw error;
      const retry = await prompts.select('登录检测失败', [
        { label: '重新检测 / 扫码登录', value: 'retry' },
        { label: '取消并返回', value: 'exit' },
      ], 0);
      if (retry === 'exit') throw new PromptCancelledError('用户终止登录');
    }
  }
}

async function executePlan(plan, args) {
  if (plan.action === 'watch-preview') return executeWatchPreview(plan, args);
  if (plan.action === 'reset-fileutils') return executeSingle(plan, 'reset-fileutils', resetFileutilsArgs(plan.projectPath));
  if (plan.action === 'cache') {
    const tokens = resolveCacheTokens(plan.cli.path, plan.cacheTypes);
    const combined = { successes: [], failures: [], warnings: [] };
    for (let index = 0; index < tokens.length; index += 1) {
      const type = tokens[index];
      progress(`[${index + 1}/${tokens.length}] 清除缓存 ${type}`);
      mergeOutcome(combined, executeSingle(plan, `cache:${type}`, cacheArgs(plan.projectPath, type)));
    }
    return combined;
  }
  return executeTargets(plan, plan.targets);
}

async function executeWatchPreview(plan, args) {
  let lastOutcome = { successes: [], failures: [], warnings: [] };
  let stopping = false;
  let previewRound = 0;
  let watcher;
  let worker = Promise.resolve();
  let heartbeat;
  let lastActivityAt = Date.now();
  let lastFingerprint = fingerprintDirectory(plan.projectPath);

  const stop = () => {
    if (stopping) return;
    stopping = true;
    watcher?.close();
  };
  const handleSignal = () => stop();
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);

  watcher = watchProjectDirectory(plan.projectPath, {
    settleMs: 700,
    onChange(change) {
      if (!stopping) {
        const files = change.paths.slice(0, 5);
        const suffix = change.paths.length > files.length ? ` 等 ${change.paths.length} 个文件` : '';
        info(`检测到实际变化: ${files.join(', ')}${suffix}`);
        lastActivityAt = Date.now();
        worker = worker.then(() => (stopping ? undefined : runPreview())).catch((error) => {
          fail(`自动预览失败: ${error.message}`);
          lastOutcome = {
            ...lastOutcome,
            failures: [{ target: 'watch', message: error.message }],
          };
        });
      }
    },
    onError(error) {
      fail(`监听文件失败: ${error.message}`);
      lastOutcome = {
        ...lastOutcome,
        failures: [{ target: 'watch', message: error.message }],
      };
      stop();
    },
  });

  async function runPreview() {
    previewRound += 1;
    const startedAt = new Date();
    lastFingerprint = fingerprintDirectory(plan.projectPath);
    section(`自动预览 #${previewRound} · ${formatClock(startedAt)}`);
    info(`本轮输入: ${plan.projectPath}`);
    info(`构建产物: ${lastFingerprint.fileCount} 个文件 / ${formatBytes(lastFingerprint.totalBytes)}`);
    info(`最新文件: ${lastFingerprint.latestFile || '(无)'} @ ${formatClock(lastFingerprint.latestMtime)}`);
    info(`产物指纹: ${shortFingerprint(lastFingerprint.hash)}`);
    info(`开始时间: ${formatClock(startedAt)}`);
    const outcome = executePreviewDirect(plan);
    const finishedAt = new Date();
    lastActivityAt = finishedAt.getTime();
    lastOutcome = outcome;
    if (outcome.failures.length) {
      for (const item of outcome.failures) fail(`${item.target}: ${item.message}`);
    } else {
      ok(`预览二维码已重新生成（第 ${previewRound} 轮）`);
    }
    hr();
    info(`完成时间: ${formatClock(finishedAt)} · 本轮 ${formatDuration(finishedAt - startedAt)} · 指纹 ${shortFingerprint(lastFingerprint.hash)}`);
    await writeResultJson(args.resultJson, makeResult(plan, outcome.successes, outcome.failures, outcome.warnings, 0, false));
    if (!stopping) {
      info('继续监听中；构建产物变化后会输出下一轮二维码，按 Ctrl+C 停止');
    }
  }

  try {
    info(`正在监听: ${plan.projectPath}`);
    info('仅当构建产物实际变化时才重新生成二维码；按 Ctrl+C 停止');
    heartbeat = setInterval(() => {
      if (stopping) return;
      const idleSeconds = Math.round((Date.now() - lastActivityAt) / 1000);
      info(`[心跳] 监听中 · 等待构建产物变化 ${idleSeconds}s · 当前指纹 ${shortFingerprint(lastFingerprint.hash)} · 最新文件 ${formatClock(lastFingerprint.latestMtime)}`);
      if (idleSeconds >= 60) {
        info('提示：若刚改源码但产物时间未变，请检查构建监听进程是否在运行。');
      }
    }, 30_000);
    await runPreview();
    while (!stopping) await new Promise((resolve) => setTimeout(resolve, 200));
    await worker;
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    watcher.close();
    process.off('SIGINT', handleSignal);
    process.off('SIGTERM', handleSignal);
  }
  ok('已停止自动预览');
  return lastOutcome;
}

function executePreviewDirect(plan) {
  const appid = plan.targets[0];
  const started = Date.now();
  const args = previewArgs({
    projectPath: plan.projectPath,
    compileCondition: plan.compileCondition,
    infoOutput: targetInfoOutput(plan.infoOutput, appid, 1),
  });
  info(formatCommand(plan.cli.path, args));
  const result = runCli(plan.cli.path, args);
  info(`耗时: ${formatDuration(Date.now() - started)}`);
  return result.code === 0
    ? { successes: [appid], failures: [], warnings: [] }
    : { successes: [], failures: [{ target: appid, message: `CLI 退出码 ${result.code}` }], warnings: [] };
}

async function executeTargets(plan, targets) {
  const outcome = { successes: [], failures: [], warnings: [] };
  for (let index = 0; index < targets.length; index += 1) {
    const appid = targets[index];
    const started = Date.now();
    const useTemp = needsTemporaryProject(plan, appid);
    let temporary = null;
    let cliStarted = false;

    if (targets.length > 1) section(`目标 ${index + 1}/${targets.length}: ${appid}`);

    try {
      let targetProjectPath = plan.projectPath;
      if (useTemp) {
        progress('创建临时项目并写入 appid');
        temporary = await createTemporaryProject(plan.projectPath, appid);
        targetProjectPath = temporary.path;
      }

      const args = uploadArgs({
        projectPath: targetProjectPath,
        version: plan.version,
        description: plan.description,
        infoOutput: targetInfoOutput(plan.infoOutput, appid, plan.targets.length),
      });
      info(formatCommand(plan.cli.path, args));
      cliStarted = true;
      const result = runCli(plan.cli.path, args);
      if (result.code !== 0) outcome.failures.push({ target: appid, message: `CLI 退出码 ${result.code}` });
      else outcome.successes.push(appid);
    } catch (error) {
      outcome.failures.push({ target: appid, message: error.message });
    } finally {
      if (temporary && cliStarted) {
        progress('关闭开发者工具中的临时项目');
        const closed = runCli(plan.cli.path, closeProjectArgs(temporary.path), { capture: true });
        if (closed.code !== 0) warn(`关闭临时项目失败（退出码 ${closed.code}），继续重试清理`);
      }
      if (temporary) {
        progress('清理临时项目');
        await temporary.cleanup().catch((error) => {
          const message = `临时目录清理失败，将在后续运行重试: ${error.message}`;
          warn(message);
          outcome.warnings.push(message);
        });
      }
      info(`耗时: ${formatDuration(Date.now() - started)}`);
    }
  }
  return outcome;
}

function executeSingle(plan, target, args) {
  const started = Date.now();
  info(formatCommand(plan.cli.path, args));
  const result = runCli(plan.cli.path, args);
  info(`耗时: ${formatDuration(Date.now() - started)}`);
  return result.code === 0
    ? { successes: [target], failures: [], warnings: [] }
    : { successes: [], failures: [{ target, message: `CLI 退出码 ${result.code}` }], warnings: [] };
}

async function retryFailedTargets(plan, initial, prompts) {
  let outcome = initial;
  while (outcome.failures.length) {
    const choice = await prompts.select('存在失败目标', [
      { label: '仅重试失败目标', value: 'retry' },
      { label: '结束并保留失败结果', value: 'exit' },
    ], 1);
    if (choice === 'exit') return outcome;
    const retryTargets = outcome.failures.map((item) => item.target);
    const retried = await executeTargets(plan, retryTargets);
    outcome = {
      successes: [...new Set([...outcome.successes, ...retried.successes])],
      failures: retried.failures,
      warnings: [...outcome.warnings, ...retried.warnings],
    };
  }
  return outcome;
}

function validateCompileCondition(value) {
  if (!value) return '';
  parseJsonc(value, 'compile-condition');
  return value;
}

function parseArguments(argv) {
  const result = {};
  let index = 0;

  // 支持位置子命令简写：upload / preview / reset / cache
  if (argv.length && !argv[0].startsWith('-') && SUBCOMMAND_ACTIONS.has(argv[0])) {
    result.action = argv[0];
    result.subcommand = true;
    index = 1;
  }

  for (; index < argv.length; index += 1) {
    const key = argv[index];
    const take = () => {
      const value = argv[++index];
      if (value == null) throw new Error(`参数缺少值: ${key}`);
      return value;
    };
    switch (key) {
      case '--action':
        result.action = take();
        result.subcommand = false;
        break;
      case '--profile': result.profile = take(); break;
      case '--project': result.project = take(); break;
      case '--build-directory': result.buildDirectory = take(); break;
      case '--appids': result.appids = splitList(take()); break;
      case '--version': result.version = take(); break;
      case '--desc': result.description = take(); break;
      case '--custom-appid': result.customAppid = take(); break;
      case '--compile-condition': result.compileCondition = take(); break;
      case '--cache-types': result.cacheTypes = splitList(take()); break;
      case '--info-output': result.infoOutput = take(); break;
      case '--result-json': result.resultJson = take(); break;
      case '--config': result.config = take(); break;
      case '--dry-run': result.dryRun = true; break;
      case '-h': case '--help': result.help = true; break;
      default: throw new Error(`未知参数: ${key}`);
    }
  }
  return result;
}

function normalizeAction(value) {
  if (value === 'reset') return 'reset-fileutils';
  if (value === 'preview' || value === 'watch') return 'watch-preview';
  if (!['upload', 'watch-preview', 'reset-fileutils', 'cache'].includes(value)) {
    throw new Error(`不支持的操作: ${value}`);
  }
  return value;
}

function validateAppids(values) {
  const result = [...new Set(values.map((value) => value.trim()))];
  for (const appid of result) if (!isValidAppid(appid)) throw new Error(`非法 AppID: ${appid}`);
  return result;
}

function normalizeCacheTypes(values) {
  const allowed = new Set(cacheChoices.map((item) => item.value));
  const normalized = [...new Set(values.map((value) => value.trim().toLowerCase().replace('seeion', 'session')))];
  if (normalized.includes('all')) return ['all'];
  for (const type of normalized) if (!allowed.has(type)) throw new Error(`未知缓存类型: ${type}`);
  return normalized.length ? normalized : ['compile'];
}

function targetInfoOutput(value, appid, count) {
  if (!value) return '';
  if (count <= 1) return path.resolve(value);
  const resolved = path.resolve(value);
  const extension = path.extname(resolved);
  const base = extension ? resolved.slice(0, -extension.length) : resolved;
  return `${base}.${appid}${extension}`;
}

function renderVersion(template, packageVersion) {
  const now = new Date();
  const two = (value) => String(value).padStart(2, '0');
  const values = {
    packageVersion,
    separator: packageVersion ? '-' : '',
    date: `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`,
    time: `${two(now.getHours())}${two(now.getMinutes())}`,
  };
  return template.replace(/\{(packageVersion|separator|date|time)\}/g, (_, key) => values[key]);
}

function actionIndex(action) { return Math.max(0, ['upload', 'watch-preview', 'reset-fileutils', 'cache'].indexOf(action)); }
function actionLabel(action) { return ({ upload: '上传代码', 'watch-preview': '自动预览', 'reset-fileutils': '重建文件监听', cache: '清除缓存' })[action]; }
function localizedLoginPolicy(policy) { return ({ always: '所有命令检测登录', 'remote-only': '仅上传/自动预览检测登录', never: '不主动检测登录' })[policy] || policy; }
function splitList(value) { return value.split(',').map((item) => item.trim()).filter(Boolean); }
function progress(message) { info(message); }
function formatDuration(ms) { return `${(ms / 1000).toFixed(1)}s`; }
function formatClock(date) {
  if (!date) return '(未知)';
  const value = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) return '(未知)';
  return value.toLocaleTimeString('zh-CN', { hour12: false });
}
function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
function mergeOutcome(target, source) {
  target.successes.push(...source.successes);
  target.failures.push(...source.failures);
  target.warnings.push(...source.warnings);
}

function makeResult(plan, successes, failures, warnings, durationMs, dryRun) {
  return {
    schemaVersion: 1,
    timestamp: new Date().toISOString(),
    status: failures.length ? 'failed' : dryRun ? 'dry-run' : 'succeeded',
    action: plan.action,
    projectPath: plan.projectPath,
    profile: plan.profileName || null,
    targets: plan.targets,
    commands: plannedCommands(plan).map((args) => ({ cli: plan.cli.path, args })),
    dryRun,
    successes,
    failures,
    warnings,
    durationMs,
  };
}

async function writeResultJson(outputPath, value) {
  if (!outputPath) return;
  const resolved = path.resolve(outputPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  resultWritten = true;
  ok(`结果 JSON: ${resolved}`);
}

function assertNodeVersion() {
  if (Number(process.versions.node.split('.')[0]) < 18) throw new Error(`需要 Node.js 18+，当前版本: ${process.versions.node}`);
}

function printHelp() {
  console.log(`微信小程序 CLI 助手（Node.js 18+，零依赖方向键交互）

交互模式:
  node scripts/bin/wechat-devtools.mjs [可选预填参数]
  .\\scripts\\bin\\upload-windows.ps1

快捷子命令:
  node scripts/bin/wechat-devtools.mjs upload [--profile dev] [--version 1.0.0] [--desc "说明"]
  node scripts/bin/wechat-devtools.mjs preview [--profile dev]
  node scripts/bin/wechat-devtools.mjs reset [--profile build]
  node scripts/bin/wechat-devtools.mjs cache [--cache-types compile]

参数模式（兼容 CI）:
  node scripts/bin/wechat-devtools.mjs --action upload [options]

选项:
  --config <path>
  --profile <name>          配置 profile 名或同级自动发现的目录名（如 dev / build）
  --project <path>
  --build-directory <name>
  --appids <wx1,wx2>
  --version <version>
  --desc <description>
  --custom-appid <appid>
  --compile-condition <json>
  --cache-types <all|storage,file,session,auth,network,compile>
  --info-output <path>
  --result-json <path>
  --dry-run
  -h, --help`);
}
