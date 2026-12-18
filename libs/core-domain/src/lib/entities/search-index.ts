export interface ContentSearchIndexEntry {
  route: string;
  title: string;
  sentences: string[];
}

export interface ContentSearchIndex {
  sessionId?: string;
  /** Publication revision that produced this index (matches manifest.contentRevision). */
  contentRevision?: string;
  builtAt: string;
  /**
   * When every page was last extracted from its HTML. An incremental build keeps it from the
   * previous index, so that a full build is forced once it gets old.
   */
  fullBuiltAt?: string;
  entries: ContentSearchIndexEntry[];
}
