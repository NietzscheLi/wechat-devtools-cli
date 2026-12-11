import path from 'node:path';
import {
  cloudEnvListArgs,
  cloudFunctionsDeployArgs,
  cloudFunctionsDownloadArgs,
  cloudFunctionsIncDeployArgs,
  cloudFunctionsInfoArgs,
  cloudFunctionsListArgs,
} from './devtools-cli.mjs';
import { discoverCloudFunctions, normalizeUserPath } from './project.mjs';
import { info } from './prompts.mjs';

export const CLOUD_OPS = new Set([
  'env-list',
  'fn-list',
  'fn-info',
  'fn-deploy',
  'fn-inc-deploy',
  'fn-download',
]);

export function normalizeCloudOp(value) {
  const op = String(value || 'env-list').trim().toLowerCase();
  if (!CLOUD_OPS.has(op)) {
    throw new Error(`不支持的云开发操作: ${value}（可选: ${[...CLOUD_OPS].join(', ')}）`);
  }
  return op;
}

export async function buildCloudPlanInteractive({ prompts, selection, args, sessionState }) {
  const op = args.cloudOp
    ? normalizeCloudOp(args.cloudOp)
    : await prompts.select('选择云开发操作', [
        { label: '查看云环境列表', value: 'env-list', hint: 'cloud env list' },
        { label: '查看云函数列表', value: 'fn-list', hint: 'cloud functions list' },
        { label: '查看云函数详情', value: 'fn-info', hint: 'cloud functions info' },
        { label: '部署云函数', value: 'fn-deploy', hint: 'cloud functions deploy' },
        { label: '增量更新云函数文件', value: 'fn-inc-deploy', hint: 'cloud functions inc-deploy' },
        { label: '下载云函数到本地', value: 'fn-download', hint: 'cloud functions download' },
      ], { allowCancel: true, cancelValue: null });

  if (!op) return null;

  const cloud = {
    op,
    envId: args.envId || sessionState?.cloudEnv || '',
    names: args.names || [],
    paths: args.paths || [],
    file: args.file || '',
    targetPath: args.downloadPath || '',
    remoteNpmInstall: Boolean(args.remoteNpmInstall),
  };

  if (op !== 'env-list') {
    cloud.envId = await prompts.ask('云环境 ID (--env)', cloud.envId);
    if (!cloud.envId) return null;
    if (sessionState) sessionState.cloudEnv = cloud.envId;
  }

  const local = await discoverCloudFunctions(selection.projectPath);

  if (op === 'fn-info') {
    cloud.names = await pickCloudFunctionNames({
      prompts,
      local,
      message: '选择要查看详情的云函数',
      preset: cloud.names,
    });
    if (!cloud.names?.length) return null;
  } else if (op === 'fn-deploy') {
    if (!cloud.names.length && !cloud.paths.length) {
      cloud.names = await pickCloudFunctionNames({
        prompts,
        local,
        message: '选择要部署的云函数',
        preset: [],
      });
      if (!cloud.names?.length) return null;
    }
    cloud.remoteNpmInstall = args.remoteNpmInstall
      ? true
      : await prompts.confirm('是否云端安装依赖（--remote-npm-install，不上传 node_modules）？', true);
    info(`云函数部署摘要: 环境 ${cloud.envId} | 函数 ${cloud.names.join(', ')}${cloud.remoteNpmInstall ? ' | 云端装依赖' : ''}`);
    if (!(await prompts.confirm('确认开始部署云函数？', true))) return null;
  } else if (op === 'fn-inc-deploy') {
    let name = cloud.names[0] || '';
    if (!name) {
      name = await pickSingleCloudFunction({ prompts, local, message: '选择要增量更新的云函数' });
      if (!name) return null;
    }
    cloud.names = [name];
    cloud.file = cloud.file || await prompts.ask('要增量更新的相对文件/目录路径（如 index.js）', 'index.js');
    if (!cloud.file) return null;
  } else if (op === 'fn-download') {
    let name = cloud.names[0] || '';
    if (!name) {
      name = await prompts.ask('要下载的云函数名称');
      if (!name) return null;
    }
    cloud.names = [name];
    const defaultDir = local.root ? path.join(local.root, name) : path.resolve(process.cwd(), name);
    const rawTarget = cloud.targetPath || await prompts.ask('下载保存目录', defaultDir);
    if (!rawTarget) return null;
    cloud.targetPath = normalizeUserPath(rawTarget, process.cwd());
  }

  return cloud;
}

export function buildCloudPlanNonInteractive({ args }) {
  const op = normalizeCloudOp(args.cloudOp || 'env-list');
  const envId = args.envId || '';
  if (op !== 'env-list' && !envId) {
    throw new Error(`云开发操作 ${op} 需要提供 --env <云环境ID>`);
  }

  const names = args.names || [];
  const paths = args.paths || [];
  const file = args.file || '';
  const targetPath = args.downloadPath ? normalizeUserPath(args.downloadPath, process.cwd()) : '';

  if (op === 'fn-info' && !names.length) throw new Error('cloud fn-info 需要 --names <fn1,fn2>');
  if (op === 'fn-deploy' && !names.length && !paths.length) throw new Error('cloud fn-deploy 需要 --names 或 --paths');
  if (op === 'fn-inc-deploy') {
    if (!names.length && !paths.length) throw new Error('cloud fn-inc-deploy 需要 --names 或 --paths');
    if (!file) throw new Error('cloud fn-inc-deploy 需要 --file <相对路径>');
  }
  if (op === 'fn-download') {
    if (!names.length) throw new Error('cloud fn-download 需要 --names <云函数名>');
    if (!targetPath) throw new Error('cloud fn-download 需要 --download-path <保存目录>');
  }

  return {
    op,
    envId,
    names,
    paths,
    file,
    targetPath,
    remoteNpmInstall: Boolean(args.remoteNpmInstall),
  };
}

export function cloudPlannedArgs(plan) {
  const { cloud, projectPath, projectAppid } = plan;
  const target = projectPath ? { projectPath } : { appid: projectAppid };

  switch (cloud.op) {
    case 'env-list':
      return cloudEnvListArgs(target);
    case 'fn-list':
      return cloudFunctionsListArgs({ envId: cloud.envId, ...target });
    case 'fn-info':
      return cloudFunctionsInfoArgs({ envId: cloud.envId, names: cloud.names, ...target });
    case 'fn-deploy':
      return cloudFunctionsDeployArgs({
        envId: cloud.envId,
        names: cloud.names,
        paths: cloud.paths,
        remoteNpmInstall: cloud.remoteNpmInstall,
        ...target,
      });
    case 'fn-inc-deploy':
      return cloudFunctionsIncDeployArgs({
        envId: cloud.envId,
        name: cloud.names[0] || '',
        funcPath: cloud.paths[0] || '',
        file: cloud.file,
        ...target,
      });
    case 'fn-download':
      return cloudFunctionsDownloadArgs({
        envId: cloud.envId,
        name: cloud.names[0],
        targetPath: cloud.targetPath,
        ...target,
      });
    default:
      throw new Error(`未知云开发操作: ${cloud.op}`);
  }
}

async function pickCloudFunctionNames({ prompts, local, message, preset }) {
  if (preset?.length) return preset;
  if (local.functions.length) {
    const picked = await prompts.multiSelect(
      `${message}（已从 ${path.basename(local.root)} 自动发现）`,
      local.functions.map((name) => ({ label: name, value: name })),
      { defaultValues: [local.functions[0]], allowCancel: true, cancelValue: null },
    );
    return picked;
  }
  const raw = await prompts.ask(`${message}（多个用逗号分隔）`);
  return raw.split(',').map((item) => item.trim()).filter(Boolean);
}

async function pickSingleCloudFunction({ prompts, local, message }) {
  if (local.functions.length) {
    return prompts.select(
      `${message}（已从 ${path.basename(local.root)} 自动发现）`,
      local.functions.map((name) => ({ label: name, value: name })),
      { allowCancel: true, cancelValue: null },
    );
  }
  return prompts.ask(message);
}
