import type { ImageOptimizationConfig } from '../ports/image-optimizer-port';

/**
 * Bump to invalidate every published image optimization when the pipeline itself changes in a way
 * that the configuration does not show (a new encoder, a different resize rule, a change of the sharp effort constants).
 */
const FINGERPRINT_VERSION = 'v1';

/**
 * Identifies the settings an image was optimized with. Two optimizations of the same source
 * bytes give the same output only when this value is the same, so a published image may be
 * reused for an unchanged source only while the fingerprint still matches.
 */
export function getImageOptimizationFingerprint(config: ImageOptimizationConfig): string {
  return [
    FINGERPRINT_VERSION,
    config.enabled ? 1 : 0,
    config.convertToWebp ? 1 : 0,
    config.quality,
    `${config.maxWidth}x${config.maxHeight}`,
    config.maxSizeBytes,
    config.preserveFormat ? 1 : 0,
  ].join('|');
}
