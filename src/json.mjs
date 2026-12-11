import { readFile, writeFile } from 'node:fs/promises';

/** Parse JSON with // comments, block comments, and trailing commas. */
export function parseJsonc(source, label = 'JSON') {
  const withoutComments = stripComments(source);
  const withoutTrailingCommas = stripTrailingCommas(withoutComments);
  try {
    return JSON.parse(withoutTrailingCommas);
  } catch (error) {
    throw new Error(`${label} 解析失败: ${error.message}`, { cause: error });
  }
}

export async function readJsonc(filePath) {
  return parseJsonc(await readFile(filePath, 'utf8'), filePath);
}

export async function writeJson(filePath, value) {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function stripComments(source) {
  let result = '';
  let inString = false;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];

    if (lineComment) {
      if (char === '\n') {
        lineComment = false;
        result += char;
      }
      continue;
    }
    if (blockComment) {
      if (char === '*' && next === '/') {
        blockComment = false;
        index += 1;
      } else if (char === '\n') {
        result += '\n';
      }
      continue;
    }
    if (inString) {
      result += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      result += char;
    } else if (char === '/' && next === '/') {
      lineComment = true;
      index += 1;
    } else if (char === '/' && next === '*') {
      blockComment = true;
      index += 1;
    } else {
      result += char;
    }
  }
  return result;
}

function stripTrailingCommas(source) {
  let result = '';
  let inString = false;
  let escaped = false;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (inString) {
      result += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      result += char;
      continue;
    }
    if (char === ',') {
      let cursor = index + 1;
      while (/\s/.test(source[cursor] ?? '')) cursor += 1;
      if (source[cursor] === '}' || source[cursor] === ']') continue;
    }
    result += char;
  }
  return result;
}
