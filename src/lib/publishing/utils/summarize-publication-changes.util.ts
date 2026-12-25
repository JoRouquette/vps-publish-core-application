export interface PublicationPageRef {
  route: string;
  vaultPath?: string;
}

export interface PublicationChanges {
  added: string[];
  modified: string[];
  removed: string[];
  /** Pages published before this publication. */
  previousTotal: number;
}

/**
 * Compares the published pages with those a publication would leave. A page whose note is still
 * published under another route (renamed folder) is not counted as removed.
 */
export function summarizePublicationChanges(
  previous: readonly PublicationPageRef[],
  next: readonly PublicationPageRef[],
  sentRoutes: ReadonlySet<string>
): PublicationChanges {
  const previousRoutes = new Set(previous.map((page) => page.route));
  const nextRoutes = new Set(next.map((page) => page.route));
  const nextVaultPaths = new Set(next.map((page) => page.vaultPath).filter(Boolean));

  return {
    added: next.filter((page) => !previousRoutes.has(page.route)).map((page) => page.route),
    modified: next
      .filter((page) => previousRoutes.has(page.route) && sentRoutes.has(page.route))
      .map((page) => page.route),
    removed: previous
      .filter(
        (page) =>
          !nextRoutes.has(page.route) && !(page.vaultPath && nextVaultPaths.has(page.vaultPath))
      )
      .map((page) => page.route),
    previousTotal: previous.length,
  };
}
