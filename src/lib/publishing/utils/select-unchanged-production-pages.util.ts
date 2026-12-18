import { type ManifestPage } from '@core-domain';

/**
 * Picks the already published pages that remain valid link targets next to the pages of a session.
 *
 * A production page is dropped when a staged page replaces it: same id, same vault path or same
 * route. The route and vault path checks mirror what the promotion applies (`promoteSession` by
 * route, `loadCollectedRoutes` by vault path); the id check only exists here, for a note that kept
 * its id but moved.
 */
export function selectUnchangedProductionPages(
  stagedPages: readonly ManifestPage[],
  productionPages: readonly ManifestPage[]
): ManifestPage[] {
  const stagedIds = new Set<string>();
  const stagedVaultPaths = new Set<string>();
  const stagedRoutes = new Set<string>();

  for (const page of stagedPages) {
    stagedIds.add(page.id);
    if (page.vaultPath) stagedVaultPaths.add(page.vaultPath);
    if (page.route) stagedRoutes.add(page.route);
  }

  return productionPages.filter(
    (page) =>
      !stagedIds.has(page.id) &&
      !(page.vaultPath && stagedVaultPaths.has(page.vaultPath)) &&
      !(page.route && stagedRoutes.has(page.route))
  );
}
