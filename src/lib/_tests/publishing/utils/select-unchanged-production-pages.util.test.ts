import { type ManifestPage } from '@core-domain';

import { selectUnchangedProductionPages } from '../../../publishing/utils/select-unchanged-production-pages.util';

const page = (id: string, route: string, vaultPath?: string): ManifestPage =>
  ({
    id,
    title: id,
    route,
    slug: id,
    publishedAt: new Date('2024-01-01T00:00:00Z'),
    vaultPath,
    relativePath: `${id}.md`,
    tags: [],
  }) as unknown as ManifestPage;

describe('selectUnchangedProductionPages', () => {
  it('keeps the production pages that no staged page replaces', () => {
    const production = [page('b', '/b', 'Vault/B.md'), page('c', '/c', 'Vault/C.md')];

    const result = selectUnchangedProductionPages([page('a', '/a', 'Vault/A.md')], production);

    expect(result.map((p) => p.id)).toEqual(['b', 'c']);
  });

  it('drops a production page replaced by a staged page with the same id', () => {
    const result = selectUnchangedProductionPages(
      [page('a', '/new', 'Vault/New.md')],
      [page('a', '/a', 'Vault/A.md')]
    );

    expect(result).toEqual([]);
  });

  it('drops a production page replaced by a staged page with the same vault path', () => {
    const result = selectUnchangedProductionPages(
      [page('new', '/new', 'Vault/A.md')],
      [page('a', '/a', 'Vault/A.md')]
    );

    expect(result).toEqual([]);
  });

  it('drops a production page replaced by a staged page with the same route', () => {
    const result = selectUnchangedProductionPages(
      [page('new', '/a', 'Vault/New.md')],
      [page('a', '/a', 'Vault/A.md')]
    );

    expect(result).toEqual([]);
  });

  it('does not match pages on a missing vault path or route', () => {
    const result = selectUnchangedProductionPages(
      [page('new', '/new', undefined)],
      [page('legacy', '/legacy', undefined)]
    );

    expect(result.map((p) => p.id)).toEqual(['legacy']);
  });
});
