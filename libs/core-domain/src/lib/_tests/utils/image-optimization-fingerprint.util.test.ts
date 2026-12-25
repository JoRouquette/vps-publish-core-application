import { getImageOptimizationFingerprint, type ImageOptimizationConfig } from '../../../index';

const baseConfig: ImageOptimizationConfig = {
  enabled: true,
  convertToWebp: true,
  quality: 85,
  maxWidth: 4096,
  maxHeight: 4096,
  maxSizeBytes: 10 * 1024 * 1024,
  preserveFormat: false,
};

describe('getImageOptimizationFingerprint', () => {
  it('is stable for the same configuration', () => {
    expect(getImageOptimizationFingerprint({ ...baseConfig })).toBe(
      getImageOptimizationFingerprint({ ...baseConfig })
    );
  });

  it.each([
    ['enabled', { enabled: false }],
    ['convertToWebp', { convertToWebp: false }],
    ['quality', { quality: 70 }],
    ['maxWidth', { maxWidth: 2048 }],
    ['maxHeight', { maxHeight: 2048 }],
    ['maxSizeBytes', { maxSizeBytes: 1024 }],
    ['preserveFormat', { preserveFormat: true }],
  ])('changes when %s changes', (_name, override) => {
    expect(getImageOptimizationFingerprint({ ...baseConfig, ...override })).not.toBe(
      getImageOptimizationFingerprint(baseConfig)
    );
  });

  it('does not depend on the order of the keys', () => {
    const reordered: ImageOptimizationConfig = {
      preserveFormat: false,
      maxSizeBytes: baseConfig.maxSizeBytes,
      maxHeight: 4096,
      maxWidth: 4096,
      quality: 85,
      convertToWebp: true,
      enabled: true,
    };
    expect(getImageOptimizationFingerprint(reordered)).toBe(
      getImageOptimizationFingerprint(baseConfig)
    );
  });
});
