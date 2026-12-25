export interface FinishSessionCommand {
  sessionId: string;
  notesProcessed: number;
  assetsProcessed: number;
  /** Vault paths of every publishable note. Absent when an older plugin finishes the session. */
  vaultPaths?: string[];
  /**
   * Hashes of the assets that the plugin skipped because they are already published and still
   * referenced. Absent when an older plugin finishes the session.
   */
  unchangedAssetHashes?: string[];
  /** Confirmation sent after a `MASS_DELETE_BLOCKED` failure. */
  allowMassDelete?: boolean;
}
