export interface ContentBacklinksEntry {
  /** Routes of the pages that link to this one, sorted. */
  backlinks: string[];
  /** True when the list was cut at the per page limit. */
  truncated?: boolean;
}

export interface ContentBacklinks {
  /** Publication revision that produced this file (matches manifest.contentRevision). */
  contentRevision?: string;
  /** Keyed by route. A page nobody links to has no entry. */
  pages: Record<string, ContentBacklinksEntry>;
}
