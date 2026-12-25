import { type Asset } from '@core-domain';

export interface UploadAssetsCommand {
  sessionId: string;
  assets: Asset[];
  deduplicationEnabled?: boolean;
  /**
   * Images the plugin did not send because it holds their source hash and the server published an
   * optimized version. The server resolves each one to the path it is published under.
   */
  skippedImages?: SkippedImage[];
}

export interface SkippedImage {
  /** Path the plugin knows the image by (the one notes reference). */
  relativePath: string;
  /** Hash of the source file, as the plugin computed it. */
  sourceHash: string;
}

export interface UploadAssetsResult {
  sessionId: string;
  /** Number of new assets uploaded */
  published: number;
  /** Number of duplicate assets skipped (hash collision) */
  skipped?: number;
  /** List of skipped asset paths (for logging/debugging) */
  skippedAssets?: string[];
  /**
   * Mapping of original asset paths to final paths (e.g., image.png → image.webp)
   * Used to update references in rendered HTML when image format changes
   */
  renamedAssets?: Record<string, string>;
  errors?: { assetName: string; message: string }[];
}
