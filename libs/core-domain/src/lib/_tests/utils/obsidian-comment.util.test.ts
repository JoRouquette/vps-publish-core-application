import { stripObsidianComments } from '@core-domain';

describe('stripObsidianComments (core-domain)', () => {
  it('removes an inline comment', () => {
    expect(stripObsidianComments('before %%hidden%% after')).toBe('before  after');
  });

  it('removes a multi-line comment', () => {
    const input = 'a\n%%\nsecret\n![[img.png]]\n[[Link]]\n%%\nb';
    expect(stripObsidianComments(input)).toBe('a\n\nb');
  });

  it('removes a multi-line comment written with CRLF', () => {
    expect(stripObsidianComments('a\r\n%%\r\nsecret\r\n%%\r\nb')).toBe('a\r\n\r\nb');
  });

  it('removes several comments independently', () => {
    expect(stripObsidianComments('1 %%a%% 2 %%b%% 3')).toBe('1  2  3');
  });

  it('keeps %% inside a fenced code block', () => {
    const input = '```\n%%not a comment%%\n```\ntext %%gone%%';
    expect(stripObsidianComments(input)).toBe('```\n%%not a comment%%\n```\ntext ');
  });

  it('keeps %% inside inline code', () => {
    expect(stripObsidianComments('use `%%x%%` here %%gone%%')).toBe('use `%%x%%` here ');
  });

  it('leaves an unclosed %% untouched', () => {
    expect(stripObsidianComments('a %% never closed')).toBe('a %% never closed');
  });

  it('returns content without comments unchanged', () => {
    expect(stripObsidianComments('plain **text**')).toBe('plain **text**');
    expect(stripObsidianComments('')).toBe('');
  });
});
