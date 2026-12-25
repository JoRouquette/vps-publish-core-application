import type { ChunkedData, ChunkMetadata } from '@core-domain/entities/chunked-data';
import {
  type CompressionPort,
  DecompressedSizeExceededError,
  type EncodingPort,
} from '@core-domain/ports/compression-port';

import {
  type ChunkAssemblerLimits,
  ChunkAssemblerService,
  ChunkUploadRejectedError,
} from '../../publishing/services/chunk-assembler.service';

// A plain function, not jest.fn: restoreAllMocks below would wipe a mock implementation.
let nextDecompressError: Error | undefined;
const compression = {
  decompress: async () => {
    const error = nextDecompressError;
    nextDecompressError = undefined;
    if (error) throw error;
    return '{"ok":true}';
  },
} as unknown as CompressionPort;
// One character of "base64" decodes to one byte: chunk sizes stay readable in the tests.
const encoding = {
  fromBase64: (value: string): Uint8Array => new TextEncoder().encode(value),
} as unknown as EncodingPort;

const SESSION = 'session-1';
const notesScope = { sessionId: SESSION, endpoint: 'notes' };

const NO_LIMITS: ChunkAssemblerLimits = {
  maxChunksPerUpload: 0,
  maxBytesPerUpload: 0,
  maxInflightBytesPerSession: 0,
  maxInflightBytesTotal: 0,
  maxDecompressedBytes: 0,
};

const chunkOf = (
  metadata: Partial<Record<keyof ChunkMetadata, unknown>> = {},
  data: unknown = 'abcd'
): ChunkedData =>
  ({
    data,
    metadata: {
      uploadId: `notes-${SESSION}-u1`,
      chunkIndex: 0,
      totalChunks: 2,
      originalSize: 100,
      compressedSize: 8,
      ...metadata,
    },
  }) as unknown as ChunkedData;

const services: ChunkAssemblerService[] = [];
const createService = (limits: Partial<ChunkAssemblerLimits> = {}) => {
  const service = new ChunkAssemblerService(compression, encoding, undefined, {
    limits: { ...NO_LIMITS, ...limits },
  });
  services.push(service);
  return service;
};

/** Lets every pending promise settle, so a still-pending store is really waiting. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const track = (promise: Promise<unknown>) => {
  const state = { settled: false, error: undefined as unknown };
  promise.then(
    () => (state.settled = true),
    (error: unknown) => {
      state.settled = true;
      state.error = error;
    }
  );
  return state;
};

afterEach(() => {
  services.splice(0).forEach((service) => service.shutdown());
});

describe('ChunkAssemblerService cleanup timer', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'window');
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('drops expired chunk stores on the cleanup interval and stops on shutdown', async () => {
    jest.useFakeTimers();
    const service = new ChunkAssemblerService(compression, encoding, undefined, {
      cleanupIntervalMs: 1000,
      chunkExpirationMs: 500,
      limits: NO_LIMITS,
    });

    await service.storeChunk(chunkOf(), notesScope);
    expect(service.getReceivedCount(`notes-${SESSION}-u1`)).toBe(1);

    jest.advanceTimersByTime(1000);
    expect(service.getReceivedCount(`notes-${SESSION}-u1`)).toBe(0);

    service.shutdown();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('uses the window timers when a window exists and clears them on shutdown', () => {
    const setInterval = jest.fn(() => 42);
    const clearInterval = jest.fn();
    Object.defineProperty(globalThis, 'window', {
      value: { setInterval, clearInterval, setTimeout: jest.fn() },
      configurable: true,
      writable: true,
    });

    const service = new ChunkAssemblerService(compression, encoding, undefined, {
      cleanupIntervalMs: 1000,
    });
    expect(setInterval).toHaveBeenCalledWith(expect.any(Function), 1000);

    service.shutdown();
    expect(clearInterval).toHaveBeenCalledWith(42);
  });
});

describe('ChunkAssemblerService bounds', () => {
  it('assembles a valid upload and frees its store', async () => {
    const service = createService();
    await service.storeChunk(chunkOf({ chunkIndex: 0 }), notesScope);
    await service.storeChunk(chunkOf({ chunkIndex: 1 }), notesScope);

    expect(service.allChunksReceived(`notes-${SESSION}-u1`)).toBe(true);
    await expect(service.assembleAndDecompress(`notes-${SESSION}-u1`)).resolves.toEqual({
      ok: true,
    });
    expect(service.getReceivedCount(`notes-${SESSION}-u1`)).toBe(0);
  });

  it('rejects an upload announcing more chunks than allowed', async () => {
    const service = createService({ maxChunksPerUpload: 2 });
    await expect(service.storeChunk(chunkOf({ totalChunks: 3 }), notesScope)).rejects.toMatchObject(
      { reason: 'too_large' }
    );
    await expect(service.storeChunk(chunkOf({ totalChunks: 2 }), notesScope)).resolves.toBe(
      undefined
    );
  });

  it('rejects an upload announcing more bytes than allowed', async () => {
    const service = createService({ maxBytesPerUpload: 8 });
    await expect(
      service.storeChunk(chunkOf({ compressedSize: 9 }), notesScope)
    ).rejects.toMatchObject({ reason: 'too_large' });
  });

  it('rejects and cleans an upload whose chunks exceed the announced size', async () => {
    const service = createService();
    await service.storeChunk(chunkOf({ chunkIndex: 0, compressedSize: 6 }), notesScope);
    await expect(
      service.storeChunk(chunkOf({ chunkIndex: 1, compressedSize: 6 }), notesScope)
    ).rejects.toMatchObject({ reason: 'too_large' });
    expect(service.getReceivedCount(`notes-${SESSION}-u1`)).toBe(0);
  });

  it('holds a new upload over the session in-flight cap until bytes are released', async () => {
    const service = createService({ maxInflightBytesPerSession: 10 });
    await service.storeChunk(chunkOf({ uploadId: `notes-${SESSION}-a` }), notesScope);

    const waiting = track(
      service.storeChunk(chunkOf({ uploadId: `notes-${SESSION}-b` }), notesScope)
    );
    // Another session is not held by this session's cap.
    await service.storeChunk(chunkOf({ uploadId: 'notes-session-2-c' }), {
      sessionId: 'session-2',
      endpoint: 'notes',
    });
    await flush();
    expect(waiting.settled).toBe(false);

    // The admitted upload can always complete: its next chunk is never held.
    await service.storeChunk(
      chunkOf({ uploadId: `notes-${SESSION}-a`, chunkIndex: 1 }),
      notesScope
    );
    await service.assembleAndDecompress(`notes-${SESSION}-a`);
    await flush();
    expect(waiting).toEqual({ settled: true, error: undefined });
    expect(service.getReceivedCount(`notes-${SESSION}-b`)).toBe(1);
  });

  it('holds a new upload over the total in-flight cap until bytes are released', async () => {
    const service = createService({ maxInflightBytesTotal: 10 });
    await service.storeChunk(chunkOf({ uploadId: `notes-${SESSION}-a` }), notesScope);

    const waiting = track(
      service.storeChunk(chunkOf({ uploadId: 'notes-session-2-b' }), {
        sessionId: 'session-2',
        endpoint: 'notes',
      })
    );
    await flush();
    expect(waiting.settled).toBe(false);

    service.deleteChunkStore(`notes-${SESSION}-a`);
    await flush();
    expect(waiting).toEqual({ settled: true, error: undefined });
  });

  it('rejects at once an upload that could never fit the in-flight caps', async () => {
    const service = createService({ maxInflightBytesPerSession: 7 });
    await expect(service.storeChunk(chunkOf(), notesScope)).rejects.toMatchObject({
      reason: 'too_large',
    });

    const total = createService({ maxInflightBytesTotal: 7 });
    await expect(total.storeChunk(chunkOf(), notesScope)).rejects.toMatchObject({
      reason: 'too_large',
    });
  });

  it.each([
    ['a negative index', { chunkIndex: -1 }],
    ['an index equal to totalChunks', { chunkIndex: 2 }],
    ['a fractional index', { chunkIndex: 0.5 }],
    ['an index given as a string', { chunkIndex: '0' }],
    ['zero chunks', { totalChunks: 0, chunkIndex: 0 }],
    ['a fractional total', { totalChunks: 1.5 }],
    ['a negative compressed size', { compressedSize: -1 }],
    ['a non-integer original size', { originalSize: 'big' }],
    ['an unsafe uploadId', { uploadId: `notes-${SESSION}-../../x` }],
    ['a non-string uploadId', { uploadId: 42 }],
  ])('rejects a chunk with %s', async (_label, metadata) => {
    const service = createService();
    await expect(service.storeChunk(chunkOf(metadata), notesScope)).rejects.toMatchObject({
      reason: 'invalid',
    });
  });

  it('rejects a chunk whose data is not a string', async () => {
    const service = createService();
    await expect(service.storeChunk(chunkOf({}, 42), notesScope)).rejects.toBeInstanceOf(
      ChunkUploadRejectedError
    );
  });

  it.each([
    ['totalChunks', { totalChunks: 3 }],
    ['compressedSize', { compressedSize: 9 }],
    ['originalSize', { originalSize: 101 }],
  ])('rejects a chunk with a conflicting %s and cleans the upload', async (_label, metadata) => {
    const service = createService();
    await service.storeChunk(chunkOf({ chunkIndex: 0 }), notesScope);

    await expect(
      service.storeChunk(chunkOf({ chunkIndex: 1, ...metadata }), notesScope)
    ).rejects.toMatchObject({ reason: 'invalid' });
    expect(service.getReceivedCount(`notes-${SESSION}-u1`)).toBe(0);
  });

  it.each([
    ['another session', 'notes-session-2-u1'],
    ['the other endpoint', `assets-${SESSION}-u1`],
    ['no suffix', `notes-${SESSION}-`],
    ['no prefix', 'u1'],
  ])('rejects an uploadId of %s', async (_label, uploadId) => {
    const service = createService();
    await expect(service.storeChunk(chunkOf({ uploadId }), notesScope)).rejects.toMatchObject({
      reason: 'invalid',
    });
    expect(service.getReceivedCount(uploadId)).toBe(0);
  });

  it('cleans the store when decompression fails', async () => {
    const service = createService();
    nextDecompressError = new Error('bad gzip');
    await service.storeChunk(chunkOf({ chunkIndex: 0 }), notesScope);
    await service.storeChunk(chunkOf({ chunkIndex: 1 }), notesScope);

    await expect(service.assembleAndDecompress(`notes-${SESSION}-u1`)).rejects.toThrow('bad gzip');
    expect(service.getReceivedCount(`notes-${SESSION}-u1`)).toBe(0);
  });

  it('passes the decompressed size limit to the compression port', async () => {
    const service = createService({ maxDecompressedBytes: 1234 });
    const spy = jest.spyOn(compression, 'decompress');
    await service.storeChunk(chunkOf({ chunkIndex: 0 }), notesScope);
    await service.storeChunk(chunkOf({ chunkIndex: 1 }), notesScope);

    await service.assembleAndDecompress(`notes-${SESSION}-u1`);
    expect(spy).toHaveBeenCalledWith(expect.any(Uint8Array), { maxBytes: 1234 });
    spy.mockRestore();
  });

  it('rejects as too large an upload whose decompressed size exceeds the limit', async () => {
    const service = createService({ maxDecompressedBytes: 10 });
    nextDecompressError = new DecompressedSizeExceededError(10);
    await service.storeChunk(chunkOf({ chunkIndex: 0 }), notesScope);
    await service.storeChunk(chunkOf({ chunkIndex: 1 }), notesScope);

    await expect(service.assembleAndDecompress(`notes-${SESSION}-u1`)).rejects.toMatchObject({
      reason: 'too_large',
    });
    expect(service.getReceivedCount(`notes-${SESSION}-u1`)).toBe(0);
  });

  it('treats 0 as a disabled limit', async () => {
    const service = createService();
    await expect(
      service.storeChunk(chunkOf({ totalChunks: 100000, compressedSize: 2 ** 40 }), notesScope)
    ).resolves.toBe(undefined);
  });
});
