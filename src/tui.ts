import readline from 'node:readline';

const isColorSupported =
  !process.env.NO_COLOR &&
  (Boolean(process.stdout.isTTY) || process.env.FORCE_COLOR === '1');

const wrap = (open: string, close: string) => (text: string) =>
  isColorSupported ? `${open}${text}${close}` : text;

export const c = {
  bold: wrap('\x1b[1m', '\x1b[22m'),
  dim: wrap('\x1b[2m', '\x1b[22m'),
  red: wrap('\x1b[31m', '\x1b[39m'),
  green: wrap('\x1b[32m', '\x1b[39m'),
  yellow: wrap('\x1b[33m', '\x1b[39m'),
  blue: wrap('\x1b[34m', '\x1b[39m'),
  magenta: wrap('\x1b[35m', '\x1b[39m'),
  cyan: wrap('\x1b[36m', '\x1b[39m'),
  gray: wrap('\x1b[90m', '\x1b[39m'),
  bgRed: wrap('\x1b[41m\x1b[97m', '\x1b[0m'),
};

export function printBanner(version = '1.0.0'): void {
  console.log('');
  console.log(
    `  ${c.bgRed(' NO-CLAUDE ')} ${c.bold(`v${version}`)} ${c.dim(
      '— Open-Source Shield for Repositories & Maintainers'
    )}`
  );
  console.log(
    `  ${c.dim(
      'Block Anthropic crawlers, Claude Code agents, & optionally adopt MITNC-1.0 safely.'
    )}`
  );
  console.log('');
}

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

export async function promptInput(
  question: string,
  defaultValue = ''
): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const suffix = defaultValue ? ` ${c.dim(`(${defaultValue})`)}` : '';
  return new Promise((resolve) => {
    rl.question(`  ${c.cyan('?')} ${c.bold(question)}${suffix}: `, (answer) => {
      rl.close();
      const trimmed = answer.trim();
      resolve(trimmed || defaultValue);
    });
  });
}

export async function promptConfirm(
  question: string,
  defaultYes = true
): Promise<boolean> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const hint = defaultYes ? 'Y/n' : 'y/N';
  return new Promise((resolve) => {
    rl.question(
      `  ${c.cyan('?')} ${c.bold(question)} ${c.dim(`(${hint})`)}: `,
      (answer) => {
        rl.close();
        const trimmed = answer.trim().toLowerCase();
        if (!trimmed) return resolve(defaultYes);
        resolve(trimmed === 'y' || trimmed === 'yes');
      }
    );
  });
}

export async function promptSelect<T extends string>(
  question: string,
  options: SelectOption<T>[],
  initialIndex = 0
): Promise<T> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return options[initialIndex].value;
  }

  return new Promise((resolve, reject) => {
    let cursor = initialIndex;
    let renderedLines = 0;

    const render = () => {
      if (renderedLines > 0) {
        process.stdout.write(`\x1b[${renderedLines}A\x1b[J`);
      }
      const lines: string[] = [];
      lines.push(
        `  ${c.cyan('?')} ${c.bold(question)} ${c.dim('(Use ↑/↓ arrows, Enter to confirm)')}`
      );
      options.forEach((opt, idx) => {
        const active = idx === cursor;
        const pointer = active ? c.cyan('❯') : ' ';
        const title = active ? c.cyan(c.bold(opt.label)) : opt.label;
        lines.push(`    ${pointer} ${title}`);
        if (opt.hint) {
          lines.push(`      ${c.dim(opt.hint)}`);
        }
      });
      renderedLines = lines.length;
      process.stdout.write(lines.join('\n') + '\n');
    };

    readline.emitKeypressEvents(process.stdin);
    const wasRaw = process.stdin.isRaw;
    process.stdin.setRawMode(true);
    process.stdin.resume();

    const cleanup = () => {
      process.stdin.removeListener('keypress', onKeypress);
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(Boolean(wasRaw));
      }
      process.stdin.pause();
    };

    const onKeypress = (_str: string, key: readline.Key) => {
      if (!key) return;
      if (key.ctrl && key.name === 'c') {
        cleanup();
        process.stdout.write('\n');
        reject(new Error('Aborted by user'));
        return;
      }
      if (key.name === 'up' || key.name === 'k') {
        cursor = (cursor - 1 + options.length) % options.length;
        render();
      } else if (key.name === 'down' || key.name === 'j') {
        cursor = (cursor + 1) % options.length;
        render();
      } else if (key.name === 'return' || key.name === 'enter') {
        cleanup();
        resolve(options[cursor].value);
      }
    };

    process.stdin.on('keypress', onKeypress);
    render();
  });
}

export interface MultiSelectOption<T> {
  value: T;
  label: string;
  hint?: string;
  selected?: boolean;
}

export async function promptMultiSelect<T>(
  question: string,
  options: MultiSelectOption<T>[],
  maxVisible = 14
): Promise<T[]> {
  if (!process.stdin.isTTY || !process.stdout.isTTY || options.length === 0) {
    return options.filter((o) => o.selected).map((o) => o.value);
  }

  return new Promise((resolve, reject) => {
    let cursor = 0;
    let renderedLines = 0;
    const selected = new Set<number>(
      options
        .map((o, i) => (o.selected ? i : -1))
        .filter((i) => i >= 0)
    );

    const render = () => {
      if (renderedLines > 0) {
        process.stdout.write(`\x1b[${renderedLines}A\x1b[J`);
      }
      const lines: string[] = [];
      lines.push(
        `  ${c.cyan('?')} ${c.bold(question)} ${c.dim(
          '(↑/↓ move, Space toggle, "a" toggle all, Enter confirm)'
        )}`
      );

      let start = 0;
      if (options.length > maxVisible) {
        start = Math.max(
          0,
          Math.min(cursor - Math.floor(maxVisible / 2), options.length - maxVisible)
        );
      }
      const end = Math.min(options.length, start + maxVisible);

      if (start > 0) {
        lines.push(`    ${c.dim(`↑ ${start} more above...`)}`);
      }

      for (let idx = start; idx < end; idx++) {
        const opt = options[idx];
        const isCur = idx === cursor;
        const isSel = selected.has(idx);
        const pointer = isCur ? c.cyan('❯') : ' ';
        const box = isSel ? c.green('◉') : c.gray('◯');
        const label = isCur ? c.bold(opt.label) : opt.label;
        const hint = opt.hint ? ` ${c.dim(opt.hint)}` : '';
        lines.push(`    ${pointer} ${box} ${label}${hint}`);
      }

      if (end < options.length) {
        lines.push(`    ${c.dim(`↓ ${options.length - end} more below...`)}`);
      }

      lines.push(`    ${c.dim(`Selected: ${selected.size} / ${options.length}`)}`);
      renderedLines = lines.length;
      process.stdout.write(lines.join('\n') + '\n');
    };

    readline.emitKeypressEvents(process.stdin);
    const wasRaw = process.stdin.isRaw;
    process.stdin.setRawMode(true);
    process.stdin.resume();

    const cleanup = () => {
      process.stdin.removeListener('keypress', onKeypress);
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(Boolean(wasRaw));
      }
      process.stdin.pause();
    };

    const onKeypress = (str: string, key: readline.Key) => {
      if (!key) return;
      if (key.ctrl && key.name === 'c') {
        cleanup();
        process.stdout.write('\n');
        reject(new Error('Aborted by user'));
        return;
      }
      if (key.name === 'up' || key.name === 'k') {
        cursor = (cursor - 1 + options.length) % options.length;
        render();
      } else if (key.name === 'down' || key.name === 'j') {
        cursor = (cursor + 1) % options.length;
        render();
      } else if (key.name === 'space') {
        if (selected.has(cursor)) selected.delete(cursor);
        else selected.add(cursor);
        render();
      } else if (str === 'a' || str === 'A') {
        if (selected.size === options.length) {
          selected.clear();
        } else {
          options.forEach((_, i) => selected.add(i));
        }
        render();
      } else if (key.name === 'return' || key.name === 'enter') {
        cleanup();
        const chosen = Array.from(selected)
          .sort((a, b) => a - b)
          .map((i) => options[i].value);
        resolve(chosen);
      }
    };

    process.stdin.on('keypress', onKeypress);
    render();
  });
}
