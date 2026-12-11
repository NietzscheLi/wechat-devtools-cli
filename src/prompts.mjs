import { emitKeypressEvents } from 'node:readline';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout, stderr } from 'node:process';

const colorEnabled = Boolean(stdout.isTTY && !process.env.NO_COLOR);
const colors = colorEnabled
  ? {
      reset: '\x1b[0m',
      cyan: '\x1b[36m',
      green: '\x1b[32m',
      yellow: '\x1b[33m',
      red: '\x1b[31m',
      dim: '\x1b[2m',
      bold: '\x1b[1m',
    }
  : { reset: '', cyan: '', green: '', yellow: '', red: '', dim: '', bold: '' };

export class PromptCancelledError extends Error {
  constructor(message = '用户取消操作') {
    super(message);
    this.name = 'PromptCancelledError';
  }
}

export function banner(title) { stdout.write(`\n${colors.bold}${colors.cyan}${title}${colors.reset}\n`); hr(); }
export function hr() { stdout.write(`${colors.cyan}${'─'.repeat(54)}${colors.reset}\n`); }
export function section(title) { stdout.write(`\n${colors.bold}${colors.cyan}${title}${colors.reset}\n`); }
export function info(message) { stdout.write(`${colors.dim}[INFO]${colors.reset} ${message}\n`); }
export function ok(message) { stdout.write(`${colors.green}[ OK ]${colors.reset} ${message}\n`); }
export function warn(message) { stderr.write(`${colors.yellow}[WARN]${colors.reset} ${message}\n`); }
export function fail(message) { stderr.write(`${colors.red}[FAIL]${colors.reset} ${message}\n`); }

/**
 * 零依赖跨平台终端交互：
 * - TTY 环境下支持方向键 ↑/↓（及 j/k）、Space 多选、a 全选、i 反选、数字键直达、Enter 确认、Esc/q 返回
 * - 非 TTY 环境自动降级为行输入，便于测试或管道重定向
 */
export class PromptSession {
  constructor({ input = stdin, output = stdout, errorOutput = stderr, requireTTY = true } = {}) {
    if (requireTTY && !input.isTTY) {
      throw new Error('交互模式需要真实终端；自动化请使用子命令参数模式（如 upload / preview / cloud）');
    }
    this.input = input;
    this.output = output;
    this.errorOutput = errorOutput;
    this.useColor = Boolean(output.isTTY && !process.env.NO_COLOR);
    this.c = this.useColor
      ? colors
      : { reset: '', cyan: '', green: '', yellow: '', red: '', dim: '', bold: '' };
  }

  get canUseRawMode() {
    return Boolean(this.input.isTTY && typeof this.input.setRawMode === 'function');
  }

  async ask(message, defaultValue = '') {
    const suffix = defaultValue === '' ? '' : ` ${this.c.dim}(回车=${defaultValue})${this.c.reset}`;
    const rl = createInterface({ input: this.input, output: this.output });
    try {
      const answer = (await rl.question(`${this.c.cyan}?${this.c.reset} ${this.c.bold}${message}${this.c.reset}${suffix}: `)).trim();
      return answer || defaultValue;
    } catch (error) {
      if (error?.code === 'ABORT_ERR') throw new PromptCancelledError();
      throw error;
    } finally {
      rl.close();
      this.input.pause();
    }
  }

  async select(message, choices, options = 0) {
    if (!choices.length) throw new Error(`可选项为空: ${message}`);
    const opts = typeof options === 'number' ? { defaultIndex: options } : (options ?? {});
    const defaultIndex = clampIndex(opts.defaultIndex ?? 0, choices.length);
    const allowCancel = Boolean(opts.allowCancel);
    const cancelValue = 'cancelValue' in opts ? opts.cancelValue : null;

    if (!this.canUseRawMode) {
      return this.#selectLineFallback(message, choices, defaultIndex, allowCancel, cancelValue);
    }

    let cursor = defaultIndex;
    let renderedLines = 0;

    const hintParts = ['↑↓ 移动', 'Enter 确认'];
    if (choices.length <= 9) hintParts.push('1-' + choices.length + ' 直达');
    if (allowCancel) hintParts.push('Esc 返回');

    const render = () => {
      if (renderedLines > 0) this.#clearLines(renderedLines);
      const lines = [
        `${this.c.cyan}?${this.c.reset} ${this.c.bold}${message}${this.c.reset} ${this.c.dim}(${hintParts.join(' · ')})${this.c.reset}`,
        ...choices.map((choice, index) => {
          const active = index === cursor;
          const pointer = active ? `${this.c.cyan}❯${this.c.reset}` : ' ';
          const num = choices.length <= 9 ? `${this.c.dim}${index + 1}.${this.c.reset} ` : '';
          const label = active ? `${this.c.cyan}${this.c.bold}${choice.label}${this.c.reset}` : choice.label;
          const desc = choice.hint ? ` ${this.c.dim}${choice.hint}${this.c.reset}` : '';
          return `  ${pointer} ${num}${label}${desc}`;
        }),
      ];
      this.output.write(`${lines.join('\n')}\n`);
      renderedLines = lines.length;
    };

    const finish = (text) => {
      if (renderedLines > 0) this.#clearLines(renderedLines);
      this.output.write(`${this.c.green}✔${this.c.reset} ${this.c.bold}${message}${this.c.reset}: ${this.c.cyan}${text}${this.c.reset}\n`);
      renderedLines = 0;
    };

    return this.#withRawKeys((key, str, resolve, reject) => {
      if (isCtrlC(key)) {
        if (renderedLines > 0) this.#clearLines(renderedLines);
        return reject(new PromptCancelledError());
      }
      if (allowCancel && (key.name === 'escape' || str === 'q' || str === 'Q')) {
        finish('返回');
        return resolve(cancelValue);
      }
      if (key.name === 'up' || str === 'k') {
        cursor = (cursor - 1 + choices.length) % choices.length;
        return render();
      }
      if (key.name === 'down' || str === 'j') {
        cursor = (cursor + 1) % choices.length;
        return render();
      }
      if (key.name === 'return' || key.name === 'enter') {
        const picked = choices[cursor];
        finish(picked.label);
        return resolve(picked.value);
      }
      if (choices.length <= 9 && /^[1-9]$/.test(str)) {
        const idx = Number(str) - 1;
        if (idx >= 0 && idx < choices.length) {
          const picked = choices[idx];
          finish(picked.label);
          return resolve(picked.value);
        }
      }
    }, render);
  }

  async multiSelect(message, choices, { defaultValues = [], allowCancel = false, cancelValue = null, minSelected = 1 } = {}) {
    if (!choices.length) throw new Error(`可选项为空: ${message}`);

    if (!this.canUseRawMode) {
      return this.#multiSelectLineFallback(message, choices, defaultValues);
    }

    let cursor = 0;
    let renderedLines = 0;
    let errorHint = '';
    const selected = new Set(
      defaultValues.filter((value) => choices.some((choice) => choice.value === value)),
    );

    const hintParts = ['↑↓ 移动', 'Space 勾选', 'a 全选', 'i 反选', 'Enter 确认'];
    if (allowCancel) hintParts.push('Esc 返回');

    const render = () => {
      if (renderedLines > 0) this.#clearLines(renderedLines);
      const lines = [
        `${this.c.cyan}?${this.c.reset} ${this.c.bold}${message}${this.c.reset} ${this.c.dim}(${hintParts.join(' · ')})${this.c.reset}`,
        ...choices.map((choice, index) => {
          const active = index === cursor;
          const checked = selected.has(choice.value);
          const pointer = active ? `${this.c.cyan}❯${this.c.reset}` : ' ';
          const box = checked ? `${this.c.green}[x]${this.c.reset}` : `${this.c.dim}[ ]${this.c.reset}`;
          const label = active ? `${this.c.cyan}${this.c.bold}${choice.label}${this.c.reset}` : choice.label;
          const desc = choice.hint ? ` ${this.c.dim}${choice.hint}${this.c.reset}` : '';
          return `  ${pointer} ${box} ${label}${desc}`;
        }),
      ];
      if (errorHint) lines.push(`  ${this.c.yellow}${errorHint}${this.c.reset}`);
      this.output.write(`${lines.join('\n')}\n`);
      renderedLines = lines.length;
    };

    const finish = (text) => {
      if (renderedLines > 0) this.#clearLines(renderedLines);
      this.output.write(`${this.c.green}✔${this.c.reset} ${this.c.bold}${message}${this.c.reset}: ${this.c.cyan}${text}${this.c.reset}\n`);
      renderedLines = 0;
    };

    return this.#withRawKeys((key, str, resolve, reject) => {
      errorHint = '';
      if (isCtrlC(key)) {
        if (renderedLines > 0) this.#clearLines(renderedLines);
        return reject(new PromptCancelledError());
      }
      if (allowCancel && (key.name === 'escape' || str === 'q' || str === 'Q')) {
        finish('返回');
        return resolve(cancelValue);
      }
      if (key.name === 'up' || str === 'k') {
        cursor = (cursor - 1 + choices.length) % choices.length;
        return render();
      }
      if (key.name === 'down' || str === 'j') {
        cursor = (cursor + 1) % choices.length;
        return render();
      }
      if (key.name === 'space') {
        const value = choices[cursor].value;
        if (selected.has(value)) selected.delete(value);
        else selected.add(value);
        return render();
      }
      if (str === 'a' || str === 'A') {
        if (selected.size === choices.length) selected.clear();
        else for (const choice of choices) selected.add(choice.value);
        return render();
      }
      if (str === 'i' || str === 'I') {
        for (const choice of choices) {
          if (selected.has(choice.value)) selected.delete(choice.value);
          else selected.add(choice.value);
        }
        return render();
      }
      if (choices.length <= 9 && /^[1-9]$/.test(str)) {
        const idx = Number(str) - 1;
        if (idx >= 0 && idx < choices.length) {
          const value = choices[idx].value;
          if (selected.has(value)) selected.delete(value);
          else selected.add(value);
          cursor = idx;
          return render();
        }
      }
      if (key.name === 'return' || key.name === 'enter') {
        const picked = choices.filter((choice) => selected.has(choice.value));
        if (picked.length < minSelected) {
          errorHint = `请至少选择 ${minSelected} 项`;
          return render();
        }
        finish(picked.map((item) => item.label).join(', '));
        return resolve(picked.map((item) => item.value));
      }
    }, render);
  }

  async confirm(message, defaultValue = false) {
    if (!this.canUseRawMode) {
      const answer = (await this.ask(`${message} [${defaultValue ? 'Y/n' : 'y/N'}]`, defaultValue ? 'Y' : 'N')).toLowerCase();
      return answer === 'y' || answer === 'yes';
    }

    const hint = defaultValue ? 'Y/n' : 'y/N';
    const render = () => {
      this.output.write(`${this.c.cyan}?${this.c.reset} ${this.c.bold}${message}${this.c.reset} ${this.c.dim}[${hint}]${this.c.reset} `);
    };

    const finish = (value) => {
      this.output.write(`\r\x1b[2K${this.c.green}✔${this.c.reset} ${this.c.bold}${message}${this.c.reset}: ${this.c.cyan}${value ? '是' : '否'}${this.c.reset}\n`);
    };

    return this.#withRawKeys((key, str, resolve, reject) => {
      if (isCtrlC(key)) {
        this.output.write('\n');
        return reject(new PromptCancelledError());
      }
      if (str === 'y' || str === 'Y') {
        finish(true);
        return resolve(true);
      }
      if (str === 'n' || str === 'N' || key.name === 'escape') {
        finish(false);
        return resolve(false);
      }
      if (key.name === 'return' || key.name === 'enter') {
        finish(defaultValue);
        return resolve(defaultValue);
      }
    }, render);
  }

  close() {
    if (this.canUseRawMode) {
      try { this.input.setRawMode(false); } catch {}
    }
    this.input.pause();
  }

  #clearLines(count) {
    this.output.write(`\x1b[${count}A\r\x1b[J`);
  }

  #withRawKeys(onKey, initialRender) {
    return new Promise((resolve, reject) => {
      emitKeypressEvents(this.input);
      const previousRaw = Boolean(this.input.isRaw);
      this.input.setRawMode(true);
      this.input.resume();
      this.output.write('\x1b[?25l');

      let settled = false;
      const cleanup = () => {
        this.input.off('keypress', handleKeypress);
        try { this.input.setRawMode(previousRaw); } catch {}
        this.input.pause();
        this.output.write('\x1b[?25h');
      };

      const done = (fn) => (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        fn(value);
      };

      const handleKeypress = (str, key = {}) => {
        try {
          onKey(key, str ?? '', done(resolve), done(reject));
        } catch (error) {
          done(reject)(error);
        }
      };

      this.input.on('keypress', handleKeypress);
      initialRender();
    });
  }

  async #selectLineFallback(message, choices, defaultIndex, allowCancel, cancelValue) {
    choices.forEach((choice, index) => {
      const desc = choice.hint ? ` (${choice.hint})` : '';
      this.output.write(`[${index + 1}] ${choice.label}${desc}\n`);
    });
    while (true) {
      const answer = await this.ask(message, String(defaultIndex + 1));
      if (allowCancel && (answer.toLowerCase() === 'q' || answer === '0')) return cancelValue;
      const index = Number(answer) - 1;
      if (Number.isInteger(index) && index >= 0 && index < choices.length) return choices[index].value;
      this.errorOutput.write(`请输入 1-${choices.length} 之间的序号\n`);
    }
  }

  async #multiSelectLineFallback(message, choices, defaultValues) {
    choices.forEach((choice, index) => this.output.write(`[${index + 1}] ${choice.label}\n`));
    const defaultIndexes = defaultValues
      .map((value) => choices.findIndex((choice) => choice.value === value) + 1)
      .filter((index) => index > 0)
      .join(',');

    while (true) {
      const answer = (await this.ask(`${message}（如 1,2，A 全选，I 反选）`, defaultIndexes)).toLowerCase();
      if (answer === 'a' || answer === 'all') return choices.map((choice) => choice.value);
      if (answer === 'i' || answer === 'invert') {
        return choices.filter((choice) => !defaultValues.includes(choice.value)).map((choice) => choice.value);
      }
      const indexes = answer.split(',').map((part) => Number(part.trim()) - 1);
      if (indexes.length && indexes.every((index) => Number.isInteger(index) && index >= 0 && index < choices.length)) {
        return [...new Set(indexes.map((index) => choices[index].value))];
      }
      this.errorOutput.write(`请输入 1-${choices.length} 的序号（逗号分隔）、A/all 或 I\n`);
    }
  }
}

function clampIndex(index, length) {
  if (!Number.isInteger(index)) return 0;
  return Math.max(0, Math.min(length - 1, index));
}

function isCtrlC(key) {
  return Boolean(key?.ctrl && key?.name === 'c');
}
