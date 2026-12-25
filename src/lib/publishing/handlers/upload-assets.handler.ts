import {
  type AssetHashPort,
  type AssetValidatorPort,
  getImageOptimizationFingerprint,
  type ImageOptimizerPort,
  type LoggerPort,
  type Manifest,
  ManifestAsset,
} from '@core-domain';

import { type CommandHandler } from '../../common/command-handler';
import {
  type SkippedImage,
  type UploadAssetsCommand,
  type UploadAssetsResult,
} from '../commands/upload-assets.command';
import { type AssetStoragePort } from '../ports/assets-storage.port';
import { type ManifestPort } from '../ports/manifest-storage.port';

type AssetStorageFactory = (sessionId: string) => AssetStoragePort;
type ManifestStorageFactory = (sessionId: string) => ManifestPort;

export class UploadAssetsHandler implements CommandHandler<
  UploadAssetsCommand,
  UploadAssetsResult
> {
  private readonly _logger;

  constructor(
    private readonly assetStorage: AssetStoragePort | AssetStorageFactory,
    private readonly manifestStorage?: ManifestPort | ManifestStorageFactory,
    private readonly assetHasher?: AssetHashPort,
    private readonly assetValidator?: AssetValidatorPort,
    private readonly maxAssetSizeBytes?: number,
    private readonly imageOptimizer?: ImageOptimizerPort,
    logger?: LoggerPort,
    /** Production manifest: where the published image of a skipped source is found. */
    private readonly productionManifest?: ManifestPort
  ) {
    this._logger = logger?.child({
      handler: 'UploadAssetHandler',
    });
    this._logger?.debug('UploadAssetHandler initialized.', {
      hasValidator: !!assetValidator,
      hasManifest: !!manifestStorage,
      hasHasher: !!assetHasher,
      hasImageOptimizer: !!imageOptimizer,
      maxAssetSizeBytes,
    });
  }

  async handle(command: UploadAssetsCommand): Promise<UploadAssetsResult> {
    const storage = this.resolveAssetStorage(command.sessionId);
    const manifest = this.manifestStorage ? this.resolveManifestStorage(command.sessionId) : null;
    const deduplicationEnabled = command.deduplicationEnabled !== false;

    const errors: { assetName: string; message: string }[] = [];
    const skippedAssets: string[] = [];
    const allStagedAssets: ManifestAsset[] = [];

    const assets = Array.isArray(command.assets) ? command.assets : [];

    // Load existing manifest if available (from production)
    const existingManifest = manifest ? await manifest.load() : null;
    const existingAssetsByHash = new Map<string, ManifestAsset>();

    if (deduplicationEnabled && existingManifest?.assets) {
      for (const asset of existingManifest.assets) {
        existingAssetsByHash.set(asset.hash, asset);
      }
    }

    this._logger?.debug(
      `Starting parallel processing of ${assets.length} assets (max 10 concurrent)`,
      {
        existingAssetsCount: existingAssetsByHash.size,
      }
    );

    // Process assets in parallel with controlled concurrency
    const CONCURRENCY = 10;
    const results: PromiseSettledResult<{
      originalFilename: string;
      finalFilename: string;
      skipped: boolean;
    }>[] = [];

    for (let i = 0; i < assets.length; i += CONCURRENCY) {
      const batch = assets.slice(i, Math.min(i + CONCURRENCY, assets.length));
      const batchResults = await Promise.allSettled(
        batch.map(async (asset) => {
          const filename = asset.relativePath || asset.fileName;
          let content = this.decodeBase64(asset.contentBase64);
          let finalFilename = filename;
          const isOptimizableImage =
            !!this.imageOptimizer && this.imageOptimizer.isOptimizable(filename);

          // The plugin hashes the file it read: keep that hash when the optimization changes the
          // bytes, so the plugin can match the published image without sending the file again.
          const sourceHash =
            isOptimizableImage && this.assetHasher
              ? await this.assetHasher.computeHash(content)
              : undefined;

          // Validate original asset before any transformation.
          // For optimizable images, defer the size limit check until after optimization
          // so large source files can still be accepted if the published asset fits.
          if (this.assetValidator) {
            const validationResult = await this.assetValidator.validate(
              content,
              filename,
              asset.mimeType,
              isOptimizableImage ? undefined : this.maxAssetSizeBytes
            );

            // Replace client MIME with detected MIME for security
            asset.mimeType = validationResult.detectedMimeType;

            this._logger?.debug('Asset validated', {
              filename,
              sizeBytes: validationResult.sizeBytes,
              detectedMimeType: validationResult.detectedMimeType,
            });
          }

          // Optimize image if optimizer is configured and image is optimizable
          if (isOptimizableImage && this.imageOptimizer) {
            try {
              const originalSize = content.length;
              const optimized = await this.imageOptimizer.optimize(content, filename);
              content = Buffer.from(optimized.data);
              // Update MIME type based on format
              asset.mimeType = this.formatToMimeType(optimized.format);
              finalFilename = optimized.optimizedFilename;

              this._logger?.info('Image optimized', {
                originalFilename: filename,
                finalFilename,
                originalSize,
                optimizedSize: content.length,
                savings: `${Math.round((1 - content.length / originalSize) * 100)}%`,
                format: optimized.format,
              });
            } catch (error) {
              // Log but continue with original image on optimization failure
              this._logger?.warn('Image optimization failed, using original', {
                filename,
                error: error instanceof Error ? error.message : 'Unknown error',
              });
            }
          }

          // Validate the published image after optimization so the enforced size limit
          // applies to the actual file written to disk.
          if (this.assetValidator && isOptimizableImage) {
            const validationResult = await this.assetValidator.validate(
              content,
              finalFilename,
              asset.mimeType,
              this.maxAssetSizeBytes
            );

            asset.mimeType = validationResult.detectedMimeType;

            this._logger?.debug('Optimized asset validated', {
              filename: finalFilename,
              sizeBytes: validationResult.sizeBytes,
              detectedMimeType: validationResult.detectedMimeType,
            });
          }

          // Compute hash for deduplication (if hasher is available)
          const hash = this.assetHasher ? await this.assetHasher.computeHash(content) : undefined;

          // Check if asset with this hash already exists
          if (deduplicationEnabled && hash) {
            const existingAsset = existingAssetsByHash.get(hash);
            if (existingAsset) {
              // Use the path actually stored on disk (existingAsset.path) as the
              // authoritative final name. This covers the case where a previous
              // publication optimised the file (e.g. .png → .webp) and the current
              // session deduplicates it: the mapping must still propagate so that
              // Leaflet overlay paths and other HTML references are rewritten.
              const publishedPath = existingAsset.path;

              this._logger?.info('Asset already exists (duplicate hash), skipping upload', {
                filename: finalFilename,
                hash,
                existingPath: publishedPath,
                publishedPathDiffersFromSource: filename !== publishedPath,
              });
              // Add existing asset to staged manifest (preserve reference)
              allStagedAssets.push(existingAsset);
              return { originalFilename: filename, finalFilename: publishedPath, skipped: true };
            }
          }

          // New asset - save to storage
          await storage.save([{ filename: finalFilename, content }]);

          // Track new asset for manifest update (if hash is available)
          if (hash) {
            const manifestAsset: ManifestAsset = {
              path: finalFilename,
              hash,
              size: content.length,
              mimeType: asset.mimeType,
              uploadedAt: new Date(),
              ...(sourceHash && sourceHash !== hash
                ? { sourceHash, optimizerFingerprint: this.optimizerFingerprint() }
                : {}),
            };
            allStagedAssets.push(manifestAsset);

            this._logger?.debug('New asset uploaded', {
              filename: finalFilename,
              hash,
              size: content.length,
              mimeType: asset.mimeType,
            });
          }

          return { originalFilename: filename, finalFilename, skipped: false };
        })
      );
      results.push(...batchResults);
    }

    // Aggregate results
    const renamedAssets: Record<string, string> = {};
    results.forEach((result, idx) => {
      if (result.status === 'rejected') {
        const asset = assets[idx];
        const message = result.reason instanceof Error ? result.reason.message : 'Unknown error';
        errors.push({ assetName: asset.fileName, message });
        this._logger?.error('Asset upload failed', { asset: asset.fileName, message });
      } else {
        if (result.value.skipped) {
          skippedAssets.push(result.value.finalFilename);
        }
        // Track renamed assets (where filename changed, e.g., .png → .webp)
        if (result.value.originalFilename !== result.value.finalFilename) {
          renamedAssets[result.value.originalFilename] = result.value.finalFilename;
        }
      }
    });

    const skippedImages = Array.isArray(command.skippedImages) ? command.skippedImages : [];
    const resolvedImages =
      skippedImages.length > 0
        ? await this.resolveSkippedImages(skippedImages, skippedAssets, renamedAssets, errors)
        : [];

    const refused = assets
      .filter((_, idx) => results[idx].status === 'rejected')
      .map((asset) => asset.relativePath || asset.fileName);
    // A refused file does not take its published version away from the pages that show it.
    resolvedImages.push(...(await this.findPublishedVersions(refused, renamedAssets)));

    const published = results.filter((r) => r.status === 'fulfilled' && !r.value.skipped).length;
    const skipped = skippedAssets.length;

    // Update manifest with all staged assets (existing + new)
    // This ensures the staging manifest contains all referenced assets
    if (manifest && allStagedAssets.length > 0) {
      // A session that sends no note has no staging manifest yet: the assets create it.
      const base = existingManifest ?? this.emptyStagingManifest(command.sessionId);
      // A session sends its assets in several requests: keep what the earlier ones staged.
      const stagedByPath = new Map<string, ManifestAsset>();
      for (const asset of base.assets ?? []) stagedByPath.set(asset.path, asset);
      for (const asset of allStagedAssets) stagedByPath.set(asset.path, asset);

      await manifest.save({
        ...base,
        assets: [...stagedByPath.values()],
        lastUpdatedAt: new Date(),
      });

      this._logger?.info('Manifest updated with all staged assets', {
        stagedAssetsCount: allStagedAssets.length,
        newCount: published,
        skippedCount: skipped,
      });
    }

    // The skipped images are not uploaded again, and the refused files keep their published
    // version: these assets join the staging manifest, otherwise the promotion would drop them.
    if (manifest && resolvedImages.length > 0) {
      const current =
        (await manifest.load().catch(() => null)) ??
        existingManifest ??
        this.emptyStagingManifest(command.sessionId);
      const byPath = new Map<string, ManifestAsset>();
      for (const asset of current.assets ?? []) byPath.set(asset.path, asset);
      for (const asset of resolvedImages) byPath.set(asset.path, asset);
      await manifest.save({
        ...current,
        assets: [...byPath.values()],
        lastUpdatedAt: new Date(),
      });
    }

    return {
      sessionId: command.sessionId,
      published,
      skipped: skipped > 0 ? skipped : undefined,
      skippedAssets: skippedAssets.length > 0 ? skippedAssets : undefined,
      renamedAssets: Object.keys(renamedAssets).length > 0 ? renamedAssets : undefined,
      errors: errors.length ? errors : undefined,
    };
  }

  /** The assets that production holds for these source files, under their own or optimized name. */
  private async findPublishedVersions(
    filenames: string[],
    renamedAssets: Record<string, string>
  ): Promise<ManifestAsset[]> {
    if (filenames.length === 0 || !this.productionManifest) return [];
    const production = await this.productionManifest.load().catch(() => null);
    const kept: ManifestAsset[] = [];
    for (const filename of filenames) {
      const optimizable = this.imageOptimizer?.isOptimizable(filename) ?? false;
      const published = (production?.assets ?? []).find(
        (asset) =>
          asset.path === filename ||
          (optimizable && !!asset.sourceHash && this.stem(asset.path) === this.stem(filename))
      );
      if (!published) continue;
      kept.push(published);
      if (published.path !== filename) renamedAssets[filename] = published.path;
    }
    return kept;
  }

  private stem(assetPath: string): string {
    return assetPath.replace(/\.[^./\\]+$/, '');
  }

  private emptyStagingManifest(sessionId: string): Manifest {
    const now = new Date();
    return { sessionId, createdAt: now, lastUpdatedAt: now, pages: [], assets: [] };
  }

  private resolveAssetStorage(sessionId: string): AssetStoragePort {
    if (typeof this.assetStorage === 'function') {
      return this.assetStorage(sessionId);
    }
    return this.assetStorage;
  }

  private resolveManifestStorage(sessionId: string): ManifestPort {
    if (!this.manifestStorage) {
      throw new Error('ManifestStorage not configured');
    }
    if (typeof this.manifestStorage === 'function') {
      return this.manifestStorage(sessionId);
    }
    return this.manifestStorage;
  }

  private decodeBase64(data: string): Buffer {
    return Buffer.from(data, 'base64');
  }

  private formatToMimeType(format: string): string {
    const mimeTypes: Record<string, string> = {
      webp: 'image/webp',
      jpeg: 'image/jpeg',
      jpg: 'image/jpeg',
      png: 'image/png',
      gif: 'image/gif',
      avif: 'image/avif',
      tiff: 'image/tiff',
      svg: 'image/svg+xml',
    };
    return mimeTypes[format.toLowerCase()] ?? `image/${format}`;
  }
  private optimizerFingerprint(): string | undefined {
    return this.imageOptimizer
      ? getImageOptimizationFingerprint(this.imageOptimizer.getConfig())
      : undefined;
  }

  private pickPublished(relativePath: string, candidates: ManifestAsset[]): ManifestAsset {
    const wanted = this.stem(relativePath);
    return candidates.find((c) => this.stem(c.path) === wanted) ?? candidates[0];
  }

  /**
   * Resolves the images the plugin skipped to the asset published for their source hash. Its path
   * goes back to the plugin as a mapping when it differs from the one notes reference
   * (image.png -> image.webp). Returns the published assets, to stage them.
   */
  private async resolveSkippedImages(
    skippedImages: SkippedImage[],
    skippedAssets: string[],
    renamedAssets: Record<string, string>,
    errors: { assetName: string; message: string }[]
  ): Promise<ManifestAsset[]> {
    const resolved = new Map<string, ManifestAsset>();
    const fingerprint = this.optimizerFingerprint();
    const publishedBySourceHash = new Map<string, ManifestAsset[]>();

    if (fingerprint !== undefined && this.productionManifest) {
      const production = await this.productionManifest.load().catch(() => null);
      for (const asset of production?.assets ?? []) {
        if (asset.sourceHash && asset.optimizerFingerprint === fingerprint) {
          const same = publishedBySourceHash.get(asset.sourceHash) ?? [];
          same.push(asset);
          publishedBySourceHash.set(asset.sourceHash, same);
        }
      }
    }

    for (const skipped of skippedImages) {
      const candidates = publishedBySourceHash.get(skipped.sourceHash);
      if (!candidates || candidates.length === 0) {
        errors.push({
          assetName: skipped.relativePath,
          message: 'The skipped image no longer matches a published asset',
        });
        this._logger?.warn('Skipped image has no published asset', {
          relativePath: skipped.relativePath,
          sourceHash: skipped.sourceHash,
        });
        continue;
      }

      // Identical sources published under several names: keep them all, since notes that are not
      // re-rendered still point to each of them, and map to the one that matches the source name.
      for (const candidate of candidates) resolved.set(candidate.path, candidate);
      const published = this.pickPublished(skipped.relativePath, candidates);
      skippedAssets.push(published.path);
      if (skipped.relativePath !== published.path) {
        renamedAssets[skipped.relativePath] = published.path;
      }
    }
    return [...resolved.values()];
  }
}
