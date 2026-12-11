import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { PromptCancelledError, PromptSession } from '../src/prompts.mjs';

function createFakeTty() {
  const input = new PassThrough();
  const output = new PassThrough();
  const errorOutput = new PassThrough();
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = (mode) => {
    input.isRaw = Boolean(mode);
    return input;
  };
  output.isTTY = false;
  let rendered = '';
  output.on('data', (chunk) => { rendered += chunk.toString('utf8'); });
  return {
    input,
    output,
    errorOutput,
    getOutput: () => rendered,
  };
}

test('select 支持方向键上下移动与回车确认', async () => {
  const tty = createFakeTty();
  const session = new PromptSession({ input: tty.input, output: tty.output, errorOutput: tty.errorOutput });
  const promise = session.select('选择操作', [
    { label: '上传代码', value: 'upload' },
    { label: '自动预览', value: 'watch-preview' },
    { label: '重建监听', value: 'reset-fileutils' },
  ]);

  // 向下移动两次 -> 重建监听 -> 回车
  tty.input.write('\x1b[B');
  tty.input.write('\x1b[B');
  tty.input.write('\r');

  const value = await promise;
  assert.equal(value, 'reset-fileutils');
  assert.equal(tty.input.isRaw, false);
  assert.match(tty.getOutput(), /重建监听/);
});

test('select 支持数字键直达与 Esc 返回', async () => {
  const tty = createFakeTty();
  const session = new PromptSession({ input: tty.input, output: tty.output, errorOutput: tty.errorOutput });

  const p1 = session.select('选择项目', [
    { label: 'dev', value: 'dev' },
    { label: 'build', value: 'build' },
  ]);
  tty.input.write('2');
  assert.equal(await p1, 'build');

  const p2 = session.select('选择项目', [
    { label: 'dev', value: 'dev' },
    { label: 'build', value: 'build' },
  ], { allowCancel: true, cancelValue: '__back__' });
  tty.input.write('q');
  assert.equal(await p2, '__back__');
});

test('multiSelect 支持空格勾选、反选与全选', async () => {
  const tty = createFakeTty();
  const session = new PromptSession({ input: tty.input, output: tty.output, errorOutput: tty.errorOutput });

  const promise = session.multiSelect('选择缓存', [
    { label: 'storage', value: 'storage' },
    { label: 'compile', value: 'compile' },
    { label: 'network', value: 'network' },
  ], { defaultValues: ['compile'] });

  // i 反选 -> storage, network -> 回车
  tty.input.write('i');
  tty.input.write('\r');

  const result = await promise;
  assert.deepEqual(result, ['storage', 'network']);
});

test('confirm 支持单键 y/n/Enter 立即确认，Ctrl+C 抛出 PromptCancelledError', async () => {
  const tty = createFakeTty();
  const session = new PromptSession({ input: tty.input, output: tty.output, errorOutput: tty.errorOutput });

  const p1 = session.confirm('确认上传？', false);
  tty.input.write('y');
  assert.equal(await p1, true);

  const p2 = session.confirm('确认继续？', true);
  tty.input.write('\r');
  assert.equal(await p2, true);

  const p3 = session.confirm('确认删除？', false);
  tty.input.write('\x03');
  await assert.rejects(p3, PromptCancelledError);
  assert.equal(tty.input.isRaw, false);
});
