import type { ChunkedData } from '@core-domain/entities/chunked-data';
import {
  type CompressionPort,
  DecompressedSizeExceededError,
  type EncodingPort,
} from '@core-domain/ports/compression-port';
import type { LoggerPort } from '@core-domain/ports/logger-port';

import { clearIntervalSafe, type IntervalHandle, setIntervalSafe } from '../../utils/timers.util';

interface ChunkStore {
  chunks: Map<number, Uint8Array>;
  metadata: ChunkedData['metadata'];
  sessionId: string;
  /** Bytes reserved for the whole upload: its announced compressed size. */
  reservedBytes: number;
  storedBytes: number;
  receivedAt: number;
}

/** Upload bounds. 0 disables a limit. */
export interface ChunkAssemblerLimits {
  maxChunksPerUpload: number;
  maxBytesPerUpload: number;
  /** Above it, a new upload of the session waits for in-flight bytes to be released. */
  maxInflightBytesPerSession: number;
  /** Above it, a new upload waits for in-flight bytes to be released. */
  maxInflightBytesTotal: number;
  /** Decompressed size of an upload; above it, the upload is refused. */
  maxDecompressedBytes: number;
}

export const DEFAULT_CHUNK_ASSEMBLER_LIMITS: ChunkAssemblerLimits = {
  maxChunksPerUpload: 200,
  maxBytesPerUpload: 512 * 1024 * 1024,
  maxInflightBytesPerSession: 1024 * 1024 * 1024,
  maxInflightBytesTotal: 1024 * 1024 * 1024,
  maxDecompressedBytes: 256 * 1024 * 1024,
};

export interface ChunkAssemblerOptions {
  cleanupIntervalMs?: number;
  chunkExpirationMs?: number;
  limits?: ChunkAssemblerLimits;
}

/** Session and endpoint a chunk was sent to; its uploadId must start with `<endpoint>-<sessionId>-`. */
export interface ChunkUploadScope {
  sessionId: string;
  endpoint: string;
}

/** A chunk refused before assembly: malformed (`invalid`) or over a limit (`too_large`). */
export class ChunkUploadRejectedError extends Error {
  constructor(
    readonly reason: 'invalid' | 'too_large',
    message: string
  ) {
    super(message);
    this.name = 'ChunkUploadRejectedError';
  }
}

const MAX_REJECTED_UPLOADS = 1000;

const SAFE_UPLOAD_ID = /^[A-Za-z0-9_-]{1,200}$/;

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/**
 * Application service for assembling and decompressing chunks
 * Pure business logic - no infrastructure dependencies
 */
export class ChunkAssemblerService {
  private readonly chunkStores = new Map<string, ChunkStore>();
  /** UploadIds refused after being stored, with the time of the refusal; expires like a store. */
  private readonly rejectedUploads = new Map<string, number>();
  private readonly cleanupIntervalMs: number;
  private readonly chunkExpirationMs: number;
  private readonly limits: ChunkAssemblerLimits;
  private waiters: Array<() => void> = [];
  private stopped = false;
  private cleanupInterval?: IntervalHandle;

  constructor(
    private readonly compression: CompressionPort,
    private readonly encoding: EncodingPort,
    private readonly logger?: LoggerPort,
    options: ChunkAssemblerOptions = {}
  ) {
    this.cleanupIntervalMs = options.cleanupIntervalMs ?? 60000; // 1 minute
    this.chunkExpirationMs = options.chunkExpirationMs ?? 600000; // 10 minutes
    this.limits = options.limits ?? DEFAULT_CHUNK_ASSEMBLER_LIMITS;
    this.startCleanup();
  }

  /**
   * Check if request contains chunk data (shape only: storeChunk validates the values)
   */
  isChunkedData(data: unknown): data is ChunkedData {
    return (
      data !== null &&
      typeof data === 'object' &&
      'metadata' in data &&
      'data' in data &&
      typeof (data as ChunkedData).metadata === 'object' &&
      'uploadId' in (data as ChunkedData).metadata &&
      'chunkIndex' in (data as ChunkedData).metadata &&
      'totalChunks' in (data as ChunkedData).metadata
    );
  }

  /**
   * Validate and store a chunk. The first chunk of an upload reserves its announced size and
   * waits while that would exceed an in-flight limit; later chunks of an admitted upload never
   * wait, so an admitted upload can always complete. Throws ChunkUploadRejectedError; a chunk
   * refused for an upload already stored drops that upload.
   */
  async storeChunk(chunk: ChunkedData, scope: ChunkUploadScope): Promise<void> {
    this.validate(chunk, scope);
    const { uploadId, chunkIndex } = chunk.metadata;
    if (this.rejectedUploads.has(uploadId)) {
      throw new ChunkUploadRejectedError(
        'invalid',
        `Upload ${uploadId} was rejected: send it again under a new uploadId`
      );
    }
    const store = await this.admit(chunk, scope.sessionId);

    const chunkBuffer = this.encoding.fromBase64(chunk.data);
    const storedBytes =
      store.storedBytes - (store.chunks.get(chunkIndex)?.length ?? 0) + chunkBuffer.length;
    if (storedBytes > store.reservedBytes) {
      this.markRejected(uploadId);
      this.deleteChunkStore(uploadId);
      throw new ChunkUploadRejectedError(
        'too_large',
        `Upload ${uploadId} exceeds its announced size of ${store.reservedBytes} bytes`
      );
    }
    store.chunks.set(chunkIndex, chunkBuffer);
    store.storedBytes = storedBytes;

    this.logger?.debug('Chunk stored', {
      uploadId,
      chunkIndex,
      chunkSize: chunkBuffer.length,
      totalStored: store.chunks.size,
    });
  }

  /**
   * Check if all chunks received
   */
  allChunksReceived(uploadId: string): boolean {
    const store = this.chunkStores.get(uploadId);
    if (!store) return false;

    return store.chunks.size === store.metadata.totalChunks;
  }

  /**
   * Get received chunk count
   */
  getReceivedCount(uploadId: string): number {
    return this.chunkStores.get(uploadId)?.chunks.size ?? 0;
  }

  /**
   * Assemble and decompress all chunks. The store is dropped whatever the outcome.
   */
  async assembleAndDecompress(uploadId: string): Promise<unknown> {
    const store = this.chunkStores.get(uploadId);
    if (!store) {
      throw new Error(`Upload ${uploadId} not found`);
    }

    try {
      return await this.assemble(uploadId, store);
    } catch (error) {
      this.markRejected(uploadId);
      throw error;
    } finally {
      this.deleteChunkStore(uploadId);
    }
  }

  /** Remember a failed upload so a resent chunk is refused, not stored as a new upload. */
  private markRejected(uploadId: string): void {
    this.rejectedUploads.delete(uploadId);
    this.rejectedUploads.set(uploadId, Date.now());
    // ponytail: oldest-first eviction keeps the trace short; a flood of failures can evict real ones
    if (this.rejectedUploads.size > MAX_REJECTED_UPLOADS) {
      this.rejectedUploads.delete(this.rejectedUploads.keys().next().value as string);
    }
  }

  /**
   * Drop a chunk store and wake the uploads waiting for in-flight bytes
   */
  deleteChunkStore(uploadId: string): void {
    if (this.chunkStores.delete(uploadId)) {
      this.wakeWaiters();
    }
  }

  private validate(chunk: ChunkedData, scope: ChunkUploadScope): void {
    const { uploadId, chunkIndex, totalChunks, originalSize, compressedSize } = chunk.metadata;
    const invalid = (message: string) => new ChunkUploadRejectedError('invalid', message);

    if (typeof uploadId !== 'string' || !SAFE_UPLOAD_ID.test(uploadId)) {
      throw invalid('Chunk uploadId is missing or has unsafe characters');
    }
    const prefix = `${scope.endpoint}-${scope.sessionId}-`;
    if (!uploadId.startsWith(prefix) || uploadId.length === prefix.length) {
      throw invalid(`Upload ${uploadId} does not belong to this session and endpoint`);
    }
    if (typeof chunk.data !== 'string') {
      throw invalid(`Chunk data of upload ${uploadId} is not a string`);
    }
    if (
      !isCount(chunkIndex) ||
      !isCount(totalChunks) ||
      !isCount(originalSize) ||
      !isCount(compressedSize) ||
      chunkIndex >= totalChunks
    ) {
      throw invalid(`Chunk metadata of upload ${uploadId} is not valid`);
    }
    const { maxChunksPerUpload, maxBytesPerUpload } = this.limits;
    if (maxChunksPerUpload > 0 && totalChunks > maxChunksPerUpload) {
      throw new ChunkUploadRejectedError(
        'too_large',
        `Upload ${uploadId} has ${totalChunks} chunks, above the limit of ${maxChunksPerUpload}`
      );
    }
    if (maxBytesPerUpload > 0 && compressedSize > maxBytesPerUpload) {
      throw new ChunkUploadRejectedError(
        'too_large',
        `Upload ${uploadId} has ${compressedSize} bytes, above the limit of ${maxBytesPerUpload}`
      );
    }
  }

  /** Returns the store of the upload, creating it once its size fits the in-flight limits. */
  private async admit(chunk: ChunkedData, sessionId: string): Promise<ChunkStore> {
    const { metadata } = chunk;
    const size = metadata.compressedSize;
    const { maxInflightBytesPerSession: perSession, maxInflightBytesTotal: total } = this.limits;
    if ((perSession > 0 && size > perSession) || (total > 0 && size > total)) {
      throw new ChunkUploadRejectedError(
        'too_large',
        `Upload ${metadata.uploadId} has ${size} bytes, above the in-flight limit`
      );
    }

    let waited = false;
    for (;;) {
      if (this.stopped) {
        throw new Error('Chunk assembler is shut down');
      }
      const existing = this.chunkStores.get(metadata.uploadId);
      if (existing) {
        this.assertSameUpload(existing, chunk, sessionId);
        return existing;
      }

      if (this.fits(sessionId, size)) {
        const store: ChunkStore = {
          chunks: new Map(),
          metadata: { ...metadata, chunkIndex: 0 },
          sessionId,
          reservedBytes: size,
          storedBytes: 0,
          receivedAt: Date.now(),
        };
        this.chunkStores.set(metadata.uploadId, store);
        return store;
      }

      if (!waited) {
        waited = true;
        this.logger?.debug('Upload waits for in-flight bytes to be released', {
          uploadId: metadata.uploadId,
          size,
        });
      }
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
      });
    }
  }

  private fits(sessionId: string, size: number): boolean {
    let sessionBytes = 0;
    let totalBytes = 0;
    for (const store of this.chunkStores.values()) {
      totalBytes += store.reservedBytes;
      if (store.sessionId === sessionId) sessionBytes += store.reservedBytes;
    }
    const { maxInflightBytesPerSession: perSession, maxInflightBytesTotal: total } = this.limits;
    return (
      (perSession === 0 || sessionBytes + size <= perSession) &&
      (total === 0 || totalBytes + size <= total)
    );
  }

  private assertSameUpload(store: ChunkStore, chunk: ChunkedData, sessionId: string): void {
    const a = store.metadata;
    const b = chunk.metadata;
    if (
      store.sessionId !== sessionId ||
      a.totalChunks !== b.totalChunks ||
      a.originalSize !== b.originalSize ||
      a.compressedSize !== b.compressedSize
    ) {
      this.markRejected(b.uploadId);
      this.deleteChunkStore(b.uploadId);
      throw new ChunkUploadRejectedError(
        'invalid',
        `Chunk ${b.chunkIndex} of upload ${b.uploadId} conflicts with the upload metadata`
      );
    }
  }

  private wakeWaiters(): void {
    const waiters = this.waiters;
    this.waiters = [];
    waiters.forEach((wake) => wake());
  }

  private async assemble(uploadId: string, store: ChunkStore): Promise<unknown> {
    const { totalChunks, compressedSize, originalSize } = store.metadata;

    // Assemble chunks in order
    const buffers: Uint8Array[] = [];
    for (let i = 0; i < totalChunks; i++) {
      const chunk = store.chunks.get(i);
      if (!chunk) {
        throw new Error(`Missing chunk ${i} for upload ${uploadId}`);
      }
      buffers.push(chunk);
    }

    const compressed = this.concatenateBuffers(buffers);

    this.logger?.debug('Chunks assembled', {
      uploadId,
      totalChunks,
      assembledSize: compressed.length,
      expectedSize: compressedSize,
    });

    if (compressed.length !== compressedSize) {
      this.logger?.warn('Assembled size mismatch', {
        uploadId,
        assembled: compressed.length,
        expected: compressedSize,
      });
    }

    // Decompress
    try {
      const decompressed = await this.compression.decompress(compressed, {
        maxBytes: this.limits.maxDecompressedBytes,
      });

      this.logger?.debug('Data decompressed', {
        uploadId,
        compressedSize: compressed.length,
        decompressedSize: decompressed.length,
        expectedSize: originalSize,
      });

      // Parse JSON
      const data: unknown = JSON.parse(decompressed);

      return data;
    } catch (error) {
      if (error instanceof DecompressedSizeExceededError) {
        throw new ChunkUploadRejectedError(
          'too_large',
          `Upload ${uploadId} decompresses to more than the limit of ${error.maxBytes} bytes`
        );
      }
      this.logger?.error('Decompression failed', {
        uploadId,
        error,
        compressedSize: compressed.length,
      });
      // `error` est `unknown` dans un catch : l'interpoler tel quel produisait
      // « [object Object] » pour toute erreur non-Error.
      const raison = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to decompress upload ${uploadId}: ${raison}`);
    }
  }

  /**
   * Start cleanup interval
   */
  private startCleanup(): void {
    this.cleanupInterval = setIntervalSafe(() => {
      this.cleanupExpiredChunks();
    }, this.cleanupIntervalMs);

    // Don't prevent process from exiting
    if (typeof this.cleanupInterval !== 'number') {
      this.cleanupInterval.unref?.();
    }
  }

  /**
   * Cleanup expired chunks
   */
  private cleanupExpiredChunks(): void {
    const now = Date.now();
    let cleaned = 0;

    for (const [uploadId, store] of this.chunkStores.entries()) {
      if (now - store.receivedAt > this.chunkExpirationMs) {
        this.chunkStores.delete(uploadId);
        cleaned++;
        this.logger?.debug('Expired chunk store cleaned', {
          uploadId,
          age: now - store.receivedAt,
        });
      }
    }

    for (const [uploadId, rejectedAt] of this.rejectedUploads) {
      if (now - rejectedAt > this.chunkExpirationMs) this.rejectedUploads.delete(uploadId);
    }

    if (cleaned > 0) {
      this.wakeWaiters();
      this.logger?.debug('Cleanup completed', { cleaned, remaining: this.chunkStores.size });
    }
  }

  /**
   * Concatenate multiple Uint8Arrays
   */
  private concatenateBuffers(buffers: Uint8Array[]): Uint8Array {
    const totalLength = buffers.reduce((acc, buf) => acc + buf.length, 0);
    const result = new Uint8Array(totalLength);
    let offset = 0;

    for (const buffer of buffers) {
      result.set(buffer, offset);
      offset += buffer.length;
    }

    return result;
  }

  /**
   * Stop cleanup interval (for graceful shutdown)
   */
  shutdown(): void {
    if (this.cleanupInterval) {
      clearIntervalSafe(this.cleanupInterval);
      this.cleanupInterval = undefined;
    }
    this.stopped = true;
    this.chunkStores.clear();
    this.wakeWaiters();
    this.logger?.debug('ChunkAssemblerService shutdown complete');
  }
}
