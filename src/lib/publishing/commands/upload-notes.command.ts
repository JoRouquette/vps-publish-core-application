import { type ManifestPage, type SanitizationRules, type SourcePackageNote } from '@core-domain';

export type UploadSessionNote = SourcePackageNote;

export interface UploadNotesCommand {
  sessionId: string;
  notes: UploadSessionNote[];
  cleanupRules?: SanitizationRules[];
  folderDisplayNames?: Record<string, string>;
  /**
   * Pages already published but absent from this batch (unchanged notes skipped by the plugin).
   * Used as link targets when rendering; they are never rendered nor stored.
   */
  existingPages?: readonly ManifestPage[];
  /**
   * Hash and size of the text each note had when it reached the server, by vault path.
   * They are what the manifest records for deduplication, because the client hashes the same
   * text. Without an entry the handler falls back to the content it renders.
   */
  sourceFingerprints?: Readonly<Record<string, SourceFingerprint>>;
}

export interface SourceFingerprint {
  hash: string;
  size: number;
}

export interface UploadNotesResult {
  sessionId: string;
  published: number;
  errors?: { noteId: string; message: string }[];
}
