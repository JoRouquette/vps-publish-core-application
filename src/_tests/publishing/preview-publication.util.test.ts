import { previewPublication } from '../../lib/publishing/utils/preview-publication.util';

const published = [
  { route: '/a', vaultPath: 'a.md' },
  { route: '/b', vaultPath: 'b.md' },
  { route: '/c', vaultPath: 'c.md' },
];

describe('previewPublication', () => {
  it('counts added, modified and removed pages against the published ones', () => {
    const preview = previewPublication({
      published,
      sent: [{ vaultPath: 'a.md' }, { vaultPath: 'd.md' }],
      vaultPaths: ['a.md', 'b.md', 'd.md'],
    });

    expect(preview.added).toEqual({ count: 1, items: ['d.md'] });
    expect(preview.modified).toEqual({ count: 1 });
    expect(preview.removed).toEqual({ count: 1, items: ['/c'] });
    expect(preview.previousTotal).toBe(3);
  });

  it('lists the properties the site shows, without the excluded ones', () => {
    const frontmatter = {
      flat: {},
      nested: { title: 'A', secret: 'x', empty: '', meta: { token: 'y' } },
      tags: ['t'],
    };

    const preview = previewPublication({
      published: [],
      sent: [{ vaultPath: 'a.md', frontmatter }],
      vaultPaths: ['a.md'],
      ignoredFrontmatterKeys: ['secret', 'meta.token'],
    });

    expect(preview.frontmatterKeys).toEqual([
      { key: 'tags', notes: 1 },
      { key: 'title', notes: 1 },
    ]);
  });

  it('keeps the complete count of a long list', () => {
    const vaultPaths = Array.from({ length: 150 }, (_, index) => `${index}.md`);

    const preview = previewPublication({
      published: [],
      sent: vaultPaths.map((vaultPath) => ({ vaultPath })),
      vaultPaths,
    });

    expect(preview.added.count).toBe(150);
    expect(preview.added.items).toHaveLength(100);
  });
});
