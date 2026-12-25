import {
  buildNoteSourceFingerprintInput as buildWithLocation,
  type NoteSourceLocation,
} from '../../utils/note-source-fingerprint.util';

const here: NoteSourceLocation = { relativePath: 'N.md' };
const buildNoteSourceFingerprintInput = (
  ...args: [string, Parameters<typeof buildWithLocation>[1]]
): string => buildWithLocation(args[0], args[1], here);

const fm = (flat: Record<string, unknown>, tags: string[] = []) => ({ flat, nested: {}, tags });

describe('buildNoteSourceFingerprintInput', () => {
  it('is stable when the frontmatter keys come in another order, at any depth', () => {
    const a = buildNoteSourceFingerprintInput(
      'body',
      fm({ a: 1, b: { x: 1, y: [{ p: 1, q: 2 }] } })
    );
    const b = buildNoteSourceFingerprintInput(
      'body',
      fm({ b: { y: [{ q: 2, p: 1 }], x: 1 }, a: 1 })
    );

    expect(a).toBe(b);
  });

  it('changes when only the frontmatter changes', () => {
    const before = buildNoteSourceFingerprintInput('body', fm({ statut: 'brouillon' }));
    const after = buildNoteSourceFingerprintInput('body', fm({ statut: 'publié' }));

    expect(after).not.toBe(before);
  });

  it('changes when only the tags change', () => {
    expect(buildNoteSourceFingerprintInput('body', fm({}, ['a']))).not.toBe(
      buildNoteSourceFingerprintInput('body', fm({}, ['b']))
    );
  });

  it('changes when only the content changes, and keeps its line endings', () => {
    expect(buildNoteSourceFingerprintInput('a\r\nb', fm({}))).not.toBe(
      buildNoteSourceFingerprintInput('a\nb', fm({}))
    );
  });

  it('does not let the content spill into the frontmatter part', () => {
    expect(buildNoteSourceFingerprintInput('x","frontmatter":{"flat":{}', fm({}))).not.toBe(
      buildNoteSourceFingerprintInput('x', fm({}))
    );
  });

  it('gives the same input before and after a JSON round trip', () => {
    const frontmatter = fm(
      { date: new Date('2026-01-02T03:04:05.000Z'), n: 1, skip: undefined, l: [1, 'a'] },
      ['t']
    );
    const sent = JSON.parse(JSON.stringify(frontmatter));

    expect(buildNoteSourceFingerprintInput('body', frontmatter)).toBe(
      buildNoteSourceFingerprintInput('body', sent)
    );
  });

  it('tolerates a missing frontmatter', () => {
    expect(() => buildNoteSourceFingerprintInput('body', undefined)).not.toThrow();
    expect(buildNoteSourceFingerprintInput('body', undefined)).toBe(
      buildNoteSourceFingerprintInput('body', fm({}))
    );
  });
});

describe('buildNoteSourceFingerprintInput with the location of the note', () => {
  const folder = {
    routeBase: '/guides',
    flattenTree: false,
    additionalFiles: ['A.md', 'B.md'],
    ignoredCleanupRuleIds: ['r1', 'r2'],
  };
  const build = (overrides: Partial<typeof folder> = {}, relativePath = 'Dossier/Note.md') =>
    buildWithLocation('body', fm({}), {
      relativePath,
      folderConfig: { ...folder, ...overrides },
    });

  it('changes when the route base changes', () => {
    expect(build({ routeBase: '/autre' })).not.toBe(build());
  });

  it('changes when the tree is flattened', () => {
    expect(build({ flattenTree: true })).not.toBe(build());
  });

  it('changes when the ignored cleanup rules change', () => {
    expect(build({ ignoredCleanupRuleIds: ['r1'] })).not.toBe(build());
  });

  it('changes when the additional files change', () => {
    expect(build({ additionalFiles: ['A.md'] })).not.toBe(build());
  });

  it('changes when the note moves inside its folder', () => {
    expect(build({}, 'Autre/Note.md')).not.toBe(build());
  });

  it('does not depend on the order of the lists', () => {
    expect(build({ ignoredCleanupRuleIds: ['r2', 'r1'], additionalFiles: ['B.md', 'A.md'] })).toBe(
      build()
    );
  });

  it('treats a missing flattenTree, additionalFiles or ignored rules as their defaults', () => {
    const explicit = buildWithLocation('body', fm({}), {
      relativePath: 'N.md',
      folderConfig: {
        routeBase: '/r',
        flattenTree: false,
        additionalFiles: [],
        ignoredCleanupRuleIds: [],
      },
    });
    const bare = buildWithLocation('body', fm({}), {
      relativePath: 'N.md',
      folderConfig: { routeBase: '/r' },
    });

    expect(bare).toBe(explicit);
  });

  it('ignores what does not change the route or the cleanup of the note', () => {
    const folderA = { routeBase: '/r', displayName: 'A', vpsId: 'v1', vaultFolder: 'X' };
    const folderB = { routeBase: '/r', displayName: 'B', vpsId: 'v2', vaultFolder: 'Y' };
    const base = buildWithLocation('body', fm({}), {
      relativePath: 'N.md',
      folderConfig: folderA,
    });
    const other = buildWithLocation('body', fm({}), {
      relativePath: 'N.md',
      folderConfig: folderB,
    });

    expect(other).toBe(base);
  });
});
