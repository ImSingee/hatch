import { describe, expect, it } from 'vitest';
import { readableMarkdown } from '../src/markdown.ts';

const lists = (levels: number, marker = '-') =>
  Array.from(
    { length: levels },
    (_, level) => `${' '.repeat(level * (marker.length + 1))}${marker} a`,
  ).join('\n');

describe('Markdown nested past reading', () => {
  it('becomes one code block that holds all of it', () => {
    for (const source of [
      '>'.repeat(3000),
      '> '.repeat(150),
      '> - '.repeat(80) + 'a',
      '1. '.repeat(150) + 'a',
      `before\n\n${lists(150)}\n\nafter`,
      lists(150, '10)'),
      `~~~~\n${'- '.repeat(150)}`,
    ]) {
      const [fence, ...rest] = readableMarkdown(source).split('\n');
      expect(fence).toMatch(/^~{3,}$/);
      expect(source).not.toContain(fence);
      expect(rest.pop()).toBe(fence);
      expect(rest.join('\n')).toBe(source);
    }
  });

  it('is told from what only looks alike', () => {
    for (const source of [
      '',
      lists(60),
      '> '.repeat(60) + 'a',
      `\`\`\`\n${' '.repeat(400)}deep code\n\`\`\``,
      '-'.repeat(500),
      '- a\n'.repeat(500),
      '**a '.repeat(500),
    ])
      expect(readableMarkdown(source)).toBe(source);
  });
});
