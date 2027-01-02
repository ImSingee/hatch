import { existsSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { validateToolCall, type JsonObject } from '@earendil-works/pi-ai';
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NodeExecutionEnv } from './node-execution-env';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EditFileDetails } from './edit-file-details';
import type { PlatformClient } from './platform-client';
import { writeEnvFile } from './env-file';
import {
  DIFF_TRUNCATION_LINE,
  MAX_EDIT_DETAILS_BYTES,
  MAX_EDIT_DIFF_INPUT_LINES,
} from './tools/edit-diff';
import { MAX_FILE_CHARS } from './tools/shared';
import { createTools } from './tools';

/** These tests only exercise file tools; platform calls must never happen. */
const stubPlatform = new Proxy({} as PlatformClient, {
  get(_target, prop) {
    return () => {
      throw new Error(`PlatformClient.${String(prop)} called in a file test`);
    };
  },
});

const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function writeFixture(root: string, filePath: string, content: string) {
  const fullPath = path.join(root, filePath);
  await mkdir(path.dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content);
}

async function setup(
  files: Record<string, string> = {},
  readOnlyFiles?: Record<string, string>,
) {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), 'hatch-agent-tools-')),
  );
  tempRoots.push(root);
  for (const [filePath, content] of Object.entries(files)) {
    await writeFixture(root, filePath, content);
  }
  const readOnlyRoot = readOnlyFiles
    ? await realpath(
        await mkdtemp(path.join(tmpdir(), 'hatch-agent-resources-')),
      )
    : undefined;
  if (readOnlyRoot) {
    tempRoots.push(readOnlyRoot);
    for (const [filePath, content] of Object.entries(readOnlyFiles ?? {})) {
      await writeFixture(readOnlyRoot, filePath, content);
    }
  }
  const env = new NodeExecutionEnv({ cwd: root });
  const tools = createTools(env, {
    platform: stubPlatform,
    ...(readOnlyRoot ? { readOnlyRoots: [readOnlyRoot] } : {}),
  });
  const getTool = (name: string) => {
    const found = tools.find((tool) => tool.name === name);
    if (!found) throw new Error(`Missing tool ${name}`);
    return found;
  };
  return { root, readOnlyRoot, env, getTool };
}

function textOf(result: { content: { type: string; text?: string }[] }) {
  return result.content
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('');
}

function editDetailsOf(result: { details?: unknown }): EditFileDetails {
  return result.details as EditFileDetails;
}

describe('agent file tools', () => {
  it('reports a missing read target without leaking realpath internals', async () => {
    const { getTool } = await setup();

    await expect(
      getTool('read_file').execute('read', { path: 'missing.ts' }),
    ).rejects.toThrow('File not found: missing.ts');
  });

  it.each([
    {},
    ...[null, '', [], {}, 0].map((empty) => ({ offset: empty, limit: empty })),
  ])(
    'reads a complete file with default pagination for %j',
    async (optional) => {
      const { root, getTool } = await setup({
        'app.ts': 'const value = 1;\n',
      });

      const result = await getTool('read_file').execute('read', {
        path: 'app.ts',
        ...optional,
      });

      expect(textOf(result)).toBe('const value = 1;\n');
      expect(result.details).toEqual({
        path: 'app.ts',
        relativePath: 'app.ts',
        absolutePath: path.join(root, 'app.ts'),
        offset: 0,
        limit: MAX_FILE_CHARS,
        truncated: false,
      });
    },
  );

  it('shows a picture file to the model, and reads text named like one', async () => {
    const { root, getTool } = await setup({ 'notes.png': 'not a picture' });
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    await writeFile(path.join(root, 'shot.png'), png);
    const read = (file: string) =>
      getTool('read_file').execute('read', { path: file, offset: 0, limit: 0 });

    expect((await read('shot.png')).content).toEqual([
      { type: 'text', text: 'shot.png (image/png, 16 bytes)' },
      { type: 'image', data: png.toString('base64'), mimeType: 'image/png' },
    ]);
    expect(textOf(await read('notes.png'))).toBe('not a picture');

    await writeFile(path.join(root, 'big.png'), Buffer.alloc(3_700_001, png));
    await expect(read('big.png')).rejects.toThrow('Make a smaller copy');
  });

  it('keeps a picture for the chat, and shows it without when that fails', async () => {
    const { root } = await setup();
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    await writeFile(path.join(root, 'shot.png'), png);
    const storePicture = vi
      .fn<PlatformClient['storePicture']>()
      .mockResolvedValueOnce('picture-1')
      .mockRejectedValueOnce(new Error('offline'));
    const read = createTools(new NodeExecutionEnv({ cwd: root }), {
      platform: { storePicture } as unknown as PlatformClient,
      sessionId: 'session-1',
    }).find((tool) => tool.name === 'read_file')!;
    const errors = vi.spyOn(console, 'error').mockReturnValue();

    const kept = await read.execute('1', { path: 'shot.png' });
    expect(kept.details).toMatchObject({ pictureId: 'picture-1' });
    expect(storePicture.mock.calls[0].slice(0, 2)).toEqual([
      'session-1',
      { name: 'shot.png', mimeType: 'image/png', body: png },
    ]);

    const shown = await read.execute('2', { path: 'shot.png' });
    expect(shown.content).toEqual(kept.content);
    expect(shown.details).not.toHaveProperty('pictureId');
    errors.mockRestore();
  });

  it('returns a continuation offset when the default read is truncated', async () => {
    const firstPage = 'a'.repeat(MAX_FILE_CHARS);
    const { root, getTool } = await setup({
      'large.txt': `${firstPage}remaining`,
    });

    const first = await getTool('read_file').execute('first', {
      path: 'large.txt',
    });
    expect(textOf(first)).toBe(
      `${firstPage}\n\n` +
        `[File content truncated. Continue reading with offset=${MAX_FILE_CHARS}.]`,
    );
    expect(first.details).toEqual({
      path: 'large.txt',
      relativePath: 'large.txt',
      absolutePath: path.join(root, 'large.txt'),
      offset: 0,
      limit: MAX_FILE_CHARS,
      truncated: true,
      nextOffset: MAX_FILE_CHARS,
    });

    const second = await getTool('read_file').execute('second', {
      path: 'large.txt',
      offset: MAX_FILE_CHARS,
    });
    expect(textOf(second)).toBe('remaining');
    expect(second.details).toEqual({
      path: 'large.txt',
      relativePath: 'large.txt',
      absolutePath: path.join(root, 'large.txt'),
      offset: MAX_FILE_CHARS,
      limit: MAX_FILE_CHARS,
      truncated: false,
    });
    expect(textOf(first).slice(0, MAX_FILE_CHARS) + textOf(second)).toBe(
      `${firstPage}remaining`,
    );
  });

  it('keeps a Unicode character intact across page boundaries', async () => {
    const prefix = 'a'.repeat(MAX_FILE_CHARS - 1);
    const { getTool } = await setup({
      'unicode.txt': `${prefix}🙂remaining`,
    });

    const first = await getTool('read_file').execute('first', {
      path: 'unicode.txt',
    });
    expect(textOf(first).startsWith(`${prefix}🙂`)).toBe(true);
    expect(first.details).toMatchObject({
      truncated: true,
      nextOffset: MAX_FILE_CHARS + 1,
    });

    const second = await getTool('read_file').execute('second', {
      path: 'unicode.txt',
      offset: MAX_FILE_CHARS + 1,
    });
    expect(textOf(second)).toBe('remaining');
  });

  it('supports custom read windows and reports the next offset', async () => {
    const { root, getTool } = await setup({
      'digits.txt': '0123456789',
    });

    const result = await getTool('read_file').execute('read', {
      path: 'digits.txt',
      offset: 2,
      limit: 3,
    });

    expect(textOf(result)).toBe(
      '234\n\n[File content truncated. Continue reading with offset=5.]',
    );
    expect(result.details).toEqual({
      path: 'digits.txt',
      relativePath: 'digits.txt',
      absolutePath: path.join(root, 'digits.txt'),
      offset: 2,
      limit: 3,
      truncated: true,
      nextOffset: 5,
    });
  });

  it('does not report another page at or beyond the end of the file', async () => {
    const { root, getTool } = await setup({
      'digits.txt': '0123456789',
    });

    const finalPage = await getTool('read_file').execute('final', {
      path: 'digits.txt',
      offset: 5,
      limit: 5,
    });
    expect(textOf(finalPage)).toBe('56789');
    expect(finalPage.details).toEqual({
      path: 'digits.txt',
      relativePath: 'digits.txt',
      absolutePath: path.join(root, 'digits.txt'),
      offset: 5,
      limit: 5,
      truncated: false,
    });

    for (const offset of [10, 11]) {
      const atOrPastEnd = await getTool('read_file').execute('at-or-past-end', {
        path: 'digits.txt',
        offset,
        limit: 5,
      });
      expect(textOf(atOrPastEnd)).toBe('');
      expect(atOrPastEnd.details).toEqual({
        path: 'digits.txt',
        relativePath: 'digits.txt',
        absolutePath: path.join(root, 'digits.txt'),
        offset,
        limit: 5,
        truncated: false,
      });
    }
  });

  it('validates bounded integer pagination parameters', async () => {
    const { getTool } = await setup();
    const readFileTool = getTool('read_file');
    const validate = (arguments_: Record<string, unknown>) =>
      validateToolCall([readFileTool], {
        type: 'toolCall',
        id: 'read',
        name: 'read_file',
        arguments: arguments_ as JsonObject,
      });

    expect(validate({ path: 'app.ts' })).toEqual({ path: 'app.ts' });
    expect(
      validate({ path: 'app.ts', offset: 2, limit: MAX_FILE_CHARS }),
    ).toEqual({ path: 'app.ts', offset: 2, limit: MAX_FILE_CHARS });
    expect(readFileTool.parameters).toMatchObject({
      properties: {
        offset: {
          anyOf: expect.arrayContaining(
            [{ type: 'integer' }, { const: '' }].map((member) =>
              expect.objectContaining(member),
            ),
          ),
        },
        limit: {
          anyOf: expect.arrayContaining(
            [{ type: 'integer' }, { const: '' }].map((member) =>
              expect.objectContaining(member),
            ),
          ),
        },
      },
    });
    for (const arguments_ of [
      { path: 'app.ts', offset: -1 },
      { path: 'app.ts', offset: Number.MAX_SAFE_INTEGER + 1 },
      { path: 'app.ts', limit: MAX_FILE_CHARS + 1 },
    ]) {
      expect(() => validate(arguments_)).toThrow(
        /Validation failed for tool "read_file"/,
      );
    }
  });

  it('edits a file with an exact replacement', async () => {
    const { root, getTool } = await setup({
      'src/app.ts': 'const greeting = "hello";\n',
    });

    const result = await getTool('edit_file').execute('edit', {
      path: 'src/app.ts',
      old_string: '"hello"',
      new_string: '"hi"',
    });

    await expect(readFile(path.join(root, 'src/app.ts'), 'utf8')).resolves.toBe(
      'const greeting = "hi";\n',
    );
    expect(textOf(result)).toContain('replaced 1 occurrence');
    expect(editDetailsOf(result)).toMatchObject({
      path: 'src/app.ts',
      replacements: 1,
      diff: '-1 const greeting = "hello";\n+1 const greeting = "hi";',
      firstChangedLine: 1,
    });
    expect(editDetailsOf(result).patch).toContain(
      '--- src/app.ts\n+++ src/app.ts\n@@ -1,1 +1,1 @@\n-const greeting = "hello";\n+const greeting = "hi";',
    );
  });

  it('writes exact contents and returns both display paths', async () => {
    const { root, getTool } = await setup();
    const content = '  const value = 1;\n\nexport { value };\n';

    const result = await getTool('write_file').execute('write', {
      path: './nested/file.ts',
      content,
    });

    await expect(
      readFile(path.join(root, 'nested/file.ts'), 'utf8'),
    ).resolves.toBe(content);
    expect(textOf(result)).toBe(
      `Wrote nested/file.ts (${content.length} chars).`,
    );
    expect(result.details).toEqual({
      path: 'nested/file.ts',
      relativePath: 'nested/file.ts',
      absolutePath: path.join(root, 'nested/file.ts'),
    });
  });

  it.each(['.hatch', '.HATCH'])(
    'never writes or edits the platform-owned %s path',
    async (managedDirectory) => {
      const { root, getTool } = await setup({
        [`apps/example/${managedDirectory}/import-map.json`]:
          '{"imports":{}}\n',
      });
      const managed = path.join(
        root,
        'apps',
        'example',
        managedDirectory,
        'import-map.json',
      );

      await expect(
        getTool('read_file').execute('read', { path: managed }),
      ).resolves.toBeDefined();
      await expect(
        getTool('write_file').execute('write', {
          path: managed,
          content: 'overwritten',
        }),
      ).rejects.toThrow('platform-owned .hatch directory');
      await expect(
        getTool('write_file').execute('write', {
          path: `apps/example/${managedDirectory}/new.json`,
          content: '{}\n',
        }),
      ).rejects.toThrow('platform-owned .hatch directory');
      await expect(
        getTool('edit_file').execute('edit', {
          path: managed,
          old_string: '{}',
          new_string: '{"changed":true}',
        }),
      ).rejects.toThrow('platform-owned .hatch directory');
      await expect(readFile(managed, 'utf8')).resolves.toBe('{"imports":{}}\n');
    },
  );

  it.each(['.HATCH'])(
    'rejects an existing file addressed through a symlinked %s alias',
    async (managedDirectory) => {
      const { root, getTool } = await setup({
        'ordinary/import-map.json': '{"imports":{}}\n',
      });
      const alias = path.join(root, 'apps', 'example', managedDirectory);
      await mkdir(path.dirname(alias), { recursive: true });
      await symlink(path.join(root, 'ordinary'), alias, 'dir');
      const addressed = `apps/example/${managedDirectory}/import-map.json`;

      await expect(
        getTool('write_file').execute('write', {
          path: addressed,
          content: 'overwritten',
        }),
      ).rejects.toThrow('platform-owned .hatch directory');
      await expect(
        getTool('edit_file').execute('edit', {
          path: addressed,
          old_string: '{}',
          new_string: '{"changed":true}',
        }),
      ).rejects.toThrow('platform-owned .hatch directory');
      await expect(
        readFile(path.join(root, 'ordinary', 'import-map.json'), 'utf8'),
      ).resolves.toBe('{"imports":{}}\n');
    },
  );

  it('inserts replacement metacharacters literally', async () => {
    const { root, getTool } = await setup({ 'app.ts': 'value = TOKEN;\n' });

    await getTool('edit_file').execute('edit', {
      path: 'app.ts',
      old_string: 'TOKEN',
      new_string: '$& $$ done',
    });

    await expect(readFile(path.join(root, 'app.ts'), 'utf8')).resolves.toBe(
      'value = $& $$ done;\n',
    );
  });

  it('requires replace_all when old_string matches more than once', async () => {
    const { root, getTool } = await setup({ 'app.ts': 'foo foo\n' });

    await getTool('read_file').execute('read', { path: 'app.ts' });
    await expect(
      getTool('edit_file').execute('edit', {
        path: 'app.ts',
        old_string: 'foo',
        new_string: 'bar',
      }),
    ).rejects.toThrow(/matched 2 times/);

    const result = await getTool('edit_file').execute('edit', {
      path: 'app.ts',
      old_string: 'foo',
      new_string: 'bar',
      replace_all: true,
    });

    await expect(readFile(path.join(root, 'app.ts'), 'utf8')).resolves.toBe(
      'bar bar\n',
    );
    expect(editDetailsOf(result)).toMatchObject({
      path: 'app.ts',
      replacements: 2,
      diff: '-1 foo foo\n+1 bar bar',
      firstChangedLine: 1,
    });
  });

  it('preserves CRLF file contents while returning LF-normalized diffs', async () => {
    const { root, getTool } = await setup({
      'app.ts': 'const one = 1;\r\nconst two = 2;\r\n',
    });

    const result = await getTool('edit_file').execute('edit', {
      path: 'app.ts',
      old_string: 'two = 2',
      new_string: 'two = 3',
    });

    await expect(readFile(path.join(root, 'app.ts'), 'utf8')).resolves.toBe(
      'const one = 1;\r\nconst two = 3;\r\n',
    );
    expect(editDetailsOf(result).diff).toBe(
      ' 1 const one = 1;\n-2 const two = 2;\n+2 const two = 3;',
    );
    expect(editDetailsOf(result).patch).not.toContain('\r');
  });

  it('bounds details for a large single-line edit', async () => {
    const original = `TOKEN${'🙂\\'.repeat(20_000)}`;
    const { root, getTool } = await setup({ 'large.js': original });

    const result = await getTool('edit_file').execute('edit', {
      path: 'large.js',
      old_string: 'TOKEN',
      new_string: 'DONE',
    });
    const details = editDetailsOf(result);

    await expect(readFile(path.join(root, 'large.js'), 'utf8')).resolves.toBe(
      original.replace('TOKEN', 'DONE'),
    );
    expect(
      Buffer.byteLength(JSON.stringify(details), 'utf8'),
    ).toBeLessThanOrEqual(MAX_EDIT_DETAILS_BYTES);
    expect(details).toMatchObject({
      diffTruncated: true,
      patchOmitted: true,
    });
    expect(details.patch).toBeUndefined();
  });

  it('bounds diff computation for a large multi-line replace_all', async () => {
    const lineCount = MAX_EDIT_DIFF_INPUT_LINES / 2;
    const original = 'TOKEN\n'.repeat(lineCount);
    const { root, getTool } = await setup({ 'large.txt': original });

    const result = await getTool('edit_file').execute('edit', {
      path: 'large.txt',
      old_string: 'TOKEN',
      new_string: 'DONE',
      replace_all: true,
    });
    const details = editDetailsOf(result);

    await expect(readFile(path.join(root, 'large.txt'), 'utf8')).resolves.toBe(
      'DONE\n'.repeat(lineCount),
    );
    expect(details).toEqual({
      path: 'large.txt',
      relativePath: 'large.txt',
      absolutePath: path.join(root, 'large.txt'),
      replacements: lineCount,
      diff: DIFF_TRUNCATION_LINE,
      diffTruncated: true,
      patchOmitted: true,
    });
  });

  it('allows symlinked files that resolve inside the workspace', async () => {
    const { root, getTool } = await setup({ 'target.ts': 'const n = 1;\n' });
    await symlink('target.ts', path.join(root, 'link.ts'));

    const readResult = await getTool('read_file').execute('read', {
      path: 'link.ts',
    });
    expect(textOf(readResult)).toBe('const n = 1;\n');

    await getTool('edit_file').execute('edit', {
      path: 'link.ts',
      old_string: '1',
      new_string: '2',
    });

    await expect(readFile(path.join(root, 'target.ts'), 'utf8')).resolves.toBe(
      'const n = 2;\n',
    );
  });

  it('rejects reads outside the workspace', async () => {
    const { root, getTool } = await setup();
    const outsideName = `outside-${path.basename(root)}.txt`;
    const outsidePath = path.join(path.dirname(root), outsideName);
    await writeFile(outsidePath, 'secret');
    try {
      await expect(
        getTool('read_file').execute('read', { path: `../${outsideName}` }),
      ).rejects.toThrow(/outside the workspace/);
    } finally {
      await rm(outsidePath, { force: true });
    }
  });

  it('rejects symlinked files that resolve outside the workspace', async () => {
    const { root, getTool } = await setup();
    const outsideName = `outside-${path.basename(root)}.txt`;
    const outsidePath = path.join(path.dirname(root), outsideName);
    await writeFile(outsidePath, 'secret');
    await symlink(outsidePath, path.join(root, 'outside-link.txt'));
    try {
      await expect(
        getTool('read_file').execute('read', { path: 'outside-link.txt' }),
      ).rejects.toThrow(/outside the workspace/);
    } finally {
      await rm(outsidePath, { force: true });
    }
  });

  it('reads and lists files inside a configured read-only root', async () => {
    const { getTool, readOnlyRoot } = await setup(
      {},
      {
        'building-apps/SKILL.md': '# Building apps\n',
        'building-apps/references/manifest.md': '# Manifest\n',
      },
    );
    if (!readOnlyRoot) throw new Error('Missing read-only fixture root');

    const skillPath = path.join(readOnlyRoot, 'building-apps', 'SKILL.md');
    const readResult = await getTool('read_file').execute('read', {
      path: skillPath,
    });
    expect(textOf(readResult)).toBe('# Building apps\n');
    expect(readResult.details).toMatchObject({
      relativePath: 'building-apps/SKILL.md',
      absolutePath: skillPath,
    });

    const listResult = await getTool('list_files').execute('list', {
      path: path.join(readOnlyRoot, 'building-apps', 'references'),
    });
    expect(textOf(listResult)).toBe('- manifest.md');
    expect(listResult.details).toMatchObject({
      relativePath: 'building-apps/references',
      absolutePath: path.join(readOnlyRoot, 'building-apps', 'references'),
    });
  });

  it('selects relative and absolute paths before file tools execute', async () => {
    const { root, readOnlyRoot, getTool } = await setup(
      { 'app.ts': 'export {};\n' },
      { 'building-apps/SKILL.md': '# Building apps\n' },
    );
    if (!readOnlyRoot) throw new Error('Missing read-only fixture root');

    expect(getTool('list_files').selectStreamStartDetails?.({})).toEqual({
      relativePath: '.',
      absolutePath: root,
    });
    expect(
      getTool('list_files').selectStreamStartDetails?.({ path: '' }),
    ).toEqual({
      relativePath: '.',
      absolutePath: root,
    });
    expect(
      getTool('list_files').selectStreamStartDetails?.({ path: null } as never),
    ).toBeUndefined();
    expect(
      getTool('read_file').selectStreamStartDetails?.({
        path: path.join(readOnlyRoot, 'building-apps', 'SKILL.md'),
      }),
    ).toEqual({
      relativePath: 'building-apps/SKILL.md',
      absolutePath: path.join(readOnlyRoot, 'building-apps', 'SKILL.md'),
    });
    expect(
      getTool('write_file').selectStreamStartDetails?.({
        path: '../outside.txt',
      }),
    ).toEqual({
      relativePath: '../outside.txt',
      absolutePath: path.resolve(root, '../outside.txt'),
    });
  });

  it('rejects symlinks escaping a configured read-only root', async () => {
    const { getTool, readOnlyRoot } = await setup(
      {},
      { 'building-apps/SKILL.md': '# Building apps\n' },
    );
    if (!readOnlyRoot) throw new Error('Missing read-only fixture root');
    const outsidePath = path.join(
      path.dirname(readOnlyRoot),
      `outside-${path.basename(readOnlyRoot)}.txt`,
    );
    await writeFile(outsidePath, 'secret');
    await symlink(
      outsidePath,
      path.join(readOnlyRoot, 'building-apps', 'outside-link.txt'),
    );
    try {
      await expect(
        getTool('read_file').execute('read', {
          path: path.join(readOnlyRoot, 'building-apps', 'outside-link.txt'),
        }),
      ).rejects.toThrow(/outside the workspace/);
    } finally {
      await rm(outsidePath, { force: true });
    }
  });

  it('never writes or edits files in a configured read-only root', async () => {
    const { getTool, readOnlyRoot } = await setup(
      {},
      { 'building-apps/SKILL.md': '# Building apps\n' },
    );
    if (!readOnlyRoot) throw new Error('Missing read-only fixture root');
    const skillPath = path.join(readOnlyRoot, 'building-apps', 'SKILL.md');

    await expect(
      getTool('edit_file').execute('edit', {
        path: skillPath,
        old_string: 'apps',
        new_string: 'tasks',
      }),
    ).rejects.toThrow(/outside the workspace/);
    await expect(
      getTool('write_file').execute('write', {
        path: skillPath,
        content: 'overwritten',
      }),
    ).rejects.toThrow(/outside the workspace/);
    await expect(
      getTool('write_file').execute('write', {
        path: path.join(readOnlyRoot, 'building-apps', 'new.md'),
        content: 'new',
      }),
    ).rejects.toThrow(/outside the workspace/);

    await expect(readFile(skillPath, 'utf8')).resolves.toBe(
      '# Building apps\n',
    );
  });
});

describe('run_command sandbox', () => {
  it.each([null, '', [], {}, 0])(
    'uses omitted command defaults for optional controls %j',
    async (empty) => {
      const { getTool } = await setup();
      const command = getTool('run_command');
      const args = {
        purpose: 'Check defaults',
        command: 'true',
        timeout_seconds: empty,
        env_keys: empty,
      };
      expect(() =>
        validateToolCall([command], {
          type: 'toolCall',
          id: 'defaults',
          name: command.name,
          arguments: args,
        }),
      ).not.toThrow();
      const result = await command.execute('defaults', args);
      expect(result.details).toEqual({ exitCode: 0 });
      expect(args.timeout_seconds).toEqual(empty);
      expect(args.env_keys).toEqual(empty);
    },
  );
  it('requires a concise purpose and validates bounded timeout overrides', async () => {
    const { getTool } = await setup();
    const commandTool = getTool('run_command');
    const validate = (arguments_: Record<string, unknown>) =>
      validateToolCall([commandTool], {
        type: 'toolCall',
        id: 'command',
        name: 'run_command',
        arguments: arguments_ as JsonObject,
      });

    expect(
      validate({ purpose: 'Check the build', command: 'pnpm build' }),
    ).toEqual({ purpose: 'Check the build', command: 'pnpm build' });
    expect(
      validate({
        purpose: 'Build the container',
        command: 'docker build .',
        timeout_seconds: 3600,
      }),
    ).toEqual({
      purpose: 'Build the container',
      command: 'docker build .',
      timeout_seconds: 3600,
    });
    expect(commandTool.parameters).toMatchObject({
      required: ['purpose', 'command'],
      properties: {
        purpose: {
          type: 'string',
          minLength: 1,
          pattern: '\\S',
          description: expect.stringMatching(/very brief.+UI title.+concise/i),
        },
        timeout_seconds: {
          anyOf: expect.arrayContaining(
            [{ type: 'integer', minimum: 1, maximum: 3600 }, { const: '' }].map(
              (member) => expect.objectContaining(member),
            ),
          ),
          description: expect.stringMatching(
            /defaults to 120.+only after.+timed out.+long-running/i,
          ),
        },
      },
    });
    const validationError = /Validation failed for tool "run_command"/;
    expect(() => validate({ command: 'true' })).toThrow(validationError);
    expect(() => validate({ purpose: '   ', command: 'true' })).toThrow(
      validationError,
    );
    expect(
      validate({ purpose: 'Check', command: 'true', timeout_seconds: 1 }),
    ).toEqual({ purpose: 'Check', command: 'true', timeout_seconds: 1 });
    expect(() =>
      validate({ purpose: 'Check', command: 'true', timeout_seconds: 3601 }),
    ).toThrow(validationError);
    await expect(
      commandTool.execute('fractional-timeout', {
        purpose: 'Reject a fractional timeout',
        command: 'true',
        timeout_seconds: 1.5,
      }),
    ).rejects.toThrow(/timeout_seconds must be an integer between 1 and 3600/);
  });

  it('uses the default timeout and forwards an explicit override', async () => {
    const { env, getTool } = await setup();
    const exec = vi.spyOn(env, 'exec').mockResolvedValue({
      ok: true,
      value: { stdout: '', stderr: '', exitCode: 0 },
    });
    const commandTool = getTool('run_command');

    await commandTool.execute('default-timeout', {
      purpose: 'Use the default timeout',
      command: 'true',
    });
    expect(exec).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ timeout: 120 }),
    );

    await commandTool.execute('custom-timeout', {
      purpose: 'Wait for a long build',
      command: 'true',
      timeout_seconds: 900,
    });
    expect(exec).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ timeout: 900 }),
    );
  });

  it('runs ordinary commands (wrapped when the sandbox is available)', async () => {
    const { getTool } = await setup();
    const result = await getTool('run_command').execute('cmd', {
      purpose: 'Verify command execution',
      command: 'echo sandbox-ok',
    });
    expect(textOf(result)).toContain('sandbox-ok');
    expect(textOf(result)).toContain('exit code: 0');
    expect(result.details).toEqual({ exitCode: 0 });
  });

  it('keeps output and exit details for a non-zero command', async () => {
    const { getTool } = await setup();
    const result = await getTool('run_command').execute('cmd', {
      purpose: 'Inspect a failing command',
      command: "printf 'command-out\\n'; printf 'command-err\\n' >&2; exit 7",
    });

    expect(textOf(result)).toContain('command-out');
    expect(textOf(result)).toContain('command-err');
    expect(textOf(result)).toContain('exit code: 7');
    expect(result.details).toEqual({ exitCode: 7 });
  });

  it('injects only explicitly selected saved environment keys', async () => {
    const { root, getTool } = await setup();
    await writeEnvFile(root, [
      { key: 'FIRST_TOKEN', value: 'first-value' },
      { key: 'SECOND_TOKEN', value: 'second-value' },
    ]);
    const result = await getTool('run_command').execute('cmd', {
      purpose: 'Verify selected environment values',
      command:
        'test "$FIRST_TOKEN" = "first-value" && ' +
        'test -z "${SECOND_TOKEN+x}" && echo selected-only',
      env_keys: ['FIRST_TOKEN'],
    });

    expect(textOf(result)).toContain('selected-only');
    expect(textOf(result)).not.toContain('first-value');
    expect(textOf(result)).not.toContain('second-value');
  });

  it('reports missing environment names without exposing stored values', async () => {
    const { root, getTool } = await setup();
    await writeEnvFile(root, [
      { key: 'PRESENT_TOKEN', value: 'never-expose-this-value' },
    ]);

    await expect(
      getTool('run_command').execute('cmd', {
        purpose: 'Check a missing environment value',
        command: 'true',
        env_keys: ['MISSING_TOKEN'],
      }),
    ).rejects.toThrow(/Missing environment keys: MISSING_TOKEN/);
  });

  it('rejects reserved and duplicate env_keys', async () => {
    const { getTool } = await setup();
    await expect(
      getTool('run_command').execute('cmd', {
        purpose: 'Reject a reserved environment value',
        command: 'true',
        env_keys: ['PATH'],
      }),
    ).rejects.toThrow(/reserved/);
    await expect(
      getTool('run_command').execute('cmd', {
        purpose: 'Reject duplicate environment values',
        command: 'true',
        env_keys: ['TOKEN', 'TOKEN'],
      }),
    ).rejects.toThrow(/unique/);
  });

  it('denies reading platform env files when the seatbelt is active', async () => {
    const { wrapShellCommand } = await import('./shell-sandbox');
    const { REPO_ROOT } = await import('./paths');
    const envFile = path.join(REPO_ROOT, '.env');
    const seatbeltActive = wrapShellCommand('true') !== 'true';
    if (!seatbeltActive || !existsSync(envFile)) {
      // Non-darwin (container boundary applies) or no .env checked out here.
      return;
    }

    const { getTool } = await setup();
    const result = await getTool('run_command').execute('cmd', {
      purpose: 'Verify platform environment isolation',
      command: `cat ${JSON.stringify(envFile)}`,
    });
    const body = textOf(result);
    expect(body).not.toContain('exit code: 0');
    expect(body).toMatch(/Operation not permitted|not permitted/i);
  });
});
