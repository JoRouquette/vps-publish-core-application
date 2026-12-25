import type { DomainFrontmatter } from '../entities/domain-frontmatter';

/**
 * Puts the keys of every object in order and lets `toJSON` (dates) run, so that the same data
 * always serializes to the same text, before or after a trip through JSON.
 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === 'object') {
    const withToJson = value as { toJSON?: () => unknown };
    if (typeof withToJson.toJSON === 'function') {
      return canonicalize(withToJson.toJSON());
    }
    const record = value as Record<string, unknown>;
    const ordered: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = canonicalize(record[key]);
      if (entry !== undefined) {
        ordered[key] = entry;
      }
    }
    return ordered;
  }
  return value;
}

/**
 * Where a note is published: the part of its folder configuration that decides its route and the
 * cleanup rules applied to it. The other fields (display name, custom index, VPS, vault folder) do
 * not change the page of the note.
 */
export interface NoteSourceLocation {
  relativePath?: string;
  folderConfig?: {
    routeBase?: string;
    flattenTree?: boolean;
    additionalFiles?: readonly string[];
    ignoredCleanupRuleIds?: readonly string[];
  };
}

const sortedCopy = (values: readonly string[] | undefined): string[] => [...(values ?? [])].sort();

function describeLocation(location: NoteSourceLocation): unknown {
  const folder = location.folderConfig;
  return {
    relativePath: location.relativePath ?? '',
    folder: {
      routeBase: folder?.routeBase ?? '',
      flattenTree: folder?.flattenTree === true,
      additionalFiles: sortedCopy(folder?.additionalFiles),
      ignoredCleanupRuleIds: sortedCopy(folder?.ignoredCleanupRuleIds),
    },
  };
}

/**
 * The text whose hash tells whether a note changed since its last publication.
 *
 * It covers the content and the frontmatter, because both shape the published page, and the
 * location of the note: a new route base or a flattened tree moves the page without touching the
 * note. The location is required, so that a caller cannot forget it and silently drift from the
 * other side. The plugin and the server must build it with this function: they compare the two
 * hashes.
 */
export function buildNoteSourceFingerprintInput(
  content: string,
  frontmatter: Partial<DomainFrontmatter> | undefined,
  location: NoteSourceLocation
): string {
  return JSON.stringify({
    content,
    frontmatter: {
      flat: canonicalize(frontmatter?.flat ?? {}),
      tags: canonicalize(frontmatter?.tags ?? []),
    },
    location: describeLocation(location),
  });
}
