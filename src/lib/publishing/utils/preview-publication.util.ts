import type { DomainFrontmatter } from '@core-domain/entities/domain-frontmatter';
import {
  buildExcludedKeySet,
  hasRenderableFrontmatterValue,
  omitExcludedFrontmatterKeys,
} from '@core-domain/utils/frontmatter-exclusion.utils';
import { normalizePropertyKey } from '@core-domain/utils/string.utils';

import {
  type PublicationPageRef,
  summarizePublicationChanges,
} from './summarize-publication-changes.util';

/** Entries listed by name in a preview; the counts are always complete. */
export const PREVIEW_LIST_LIMIT = 100;

export interface PublicationPreview {
  /** Vault paths of the sent notes that the site does not publish yet. */
  added: { count: number; items: string[] };
  modified: { count: number };
  /** Routes of the published pages that this publication removes. */
  removed: { count: number; items: string[] };
  previousTotal: number;
  /** Properties of the sent notes that the site shows. */
  frontmatterKeys: { key: string; notes: number }[];
}

export interface PublicationPreviewInput {
  published: readonly PublicationPageRef[];
  sent: readonly { vaultPath: string; frontmatter?: DomainFrontmatter }[];
  /** Every publishable note of the vault, sent or unchanged. */
  vaultPaths: readonly string[];
  ignoredFrontmatterKeys?: readonly string[];
}

function countFrontmatterKeys({
  sent,
  ignoredFrontmatterKeys,
}: PublicationPreviewInput): PublicationPreview['frontmatterKeys'] {
  const tagsExcluded = buildExcludedKeySet(ignoredFrontmatterKeys).has(
    normalizePropertyKey('tags')
  );
  const counts = new Map<string, number>();

  for (const { frontmatter } of sent) {
    const shown = omitExcludedFrontmatterKeys(frontmatter?.nested ?? {}, ignoredFrontmatterKeys);
    const keys = new Set(
      Object.keys(shown).filter((key) => hasRenderableFrontmatterValue(shown[key]))
    );
    if (!tagsExcluded && hasRenderableFrontmatterValue(frontmatter?.tags)) keys.add('tags');
    for (const key of keys) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }

  return [...counts]
    .map(([key, notes]) => ({ key, notes }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * What a publication would change, from the notes received and the vault paths, without
 * rendering anything. A renamed note counts as one page removed and one added.
 */
export function previewPublication(input: PublicationPreviewInput): PublicationPreview {
  const { published, sent, vaultPaths } = input;
  const inVault = new Set(vaultPaths);
  const sentPaths = new Set(sent.map((note) => note.vaultPath));
  const publishedPaths = new Set(published.map((page) => page.vaultPath));

  const kept = published.filter((page) => !page.vaultPath || inVault.has(page.vaultPath));
  const created = [...sentPaths]
    .filter((vaultPath) => !publishedPaths.has(vaultPath))
    .map((vaultPath) => ({ route: `vault:${vaultPath}`, vaultPath }));

  const changes = summarizePublicationChanges(
    published,
    [...kept, ...created],
    new Set(
      published
        .filter((page) => page.vaultPath && sentPaths.has(page.vaultPath))
        .map((page) => page.route)
    )
  );

  return {
    added: {
      count: created.length,
      items: created.slice(0, PREVIEW_LIST_LIMIT).map((page) => page.vaultPath),
    },
    modified: { count: changes.modified.length },
    removed: { count: changes.removed.length, items: changes.removed.slice(0, PREVIEW_LIST_LIMIT) },
    previousTotal: changes.previousTotal,
    frontmatterKeys: countFrontmatterKeys(input),
  };
}
