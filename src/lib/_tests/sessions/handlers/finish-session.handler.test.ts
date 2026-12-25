import { type Session } from '@core-domain';

import { type IdGeneratorPort } from '../../../../lib/ports/id-generator.port';
import { type FinishSessionCommand } from '../../../../lib/sessions/commands/finish-session.command';
import { FinishSessionHandler } from '../../../../lib/sessions/handlers/finish-session.handler';
import { type SessionRepository } from '../../../../lib/sessions/ports/session.repository';
import { FakeLogger } from '../../helpers/fake-logger';

describe('FinishSessionHandler', () => {
  let sessionRepository: jest.Mocked<SessionRepository>;
  let logger: FakeLogger;
  let handler: FinishSessionHandler;
  let idGenerator: jest.Mocked<IdGeneratorPort>;

  const baseSession: Session = {
    id: 'session-1',
    status: 'active',
    notesProcessed: 0,
    assetsProcessed: 0,
    notesPlanned: 5,
    assetsPlanned: 3,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => {
    sessionRepository = {
      findById: jest.fn(),
      save: jest.fn(),
    } as any;

    logger = new FakeLogger();

    idGenerator = { generateId: jest.fn().mockReturnValue('job-new') } as any;

    handler = new FinishSessionHandler(sessionRepository, logger, idGenerator);
  });

  describe('replaying finish', () => {
    const command: FinishSessionCommand = {
      sessionId: 'session-1',
      notesProcessed: 5,
      assetsProcessed: 2,
    };
    const finished = (state: 'queued' | 'processing' | 'completed' | 'failed'): Session => ({
      ...baseSession,
      status: 'finished',
      finalization: { jobId: 'job-1', state, updatedAt: '2026-12-02T10:00:00.000Z' },
    });

    it.each(['queued', 'processing', 'completed'] as const)(
      'returns the existing job and saves nothing when finalization is %s',
      async (state) => {
        sessionRepository.findById.mockResolvedValue(finished(state));

        const result = await handler.handle(command);

        expect(result).toEqual({
          sessionId: 'session-1',
          success: true,
          replayedFinalization: { jobId: 'job-1', state },
        });
        expect(sessionRepository.save).not.toHaveBeenCalled();
      }
    );

    it('records a new queued job in the session when a failed finalization is retried', async () => {
      sessionRepository.findById.mockResolvedValue(finished('failed'));
      sessionRepository.save.mockResolvedValue(undefined);

      const result = await handler.handle(command);

      expect(result).toEqual({
        sessionId: 'session-1',
        success: true,
        finalizationJobId: 'job-new',
      });
      expect(sessionRepository.save).toHaveBeenCalledTimes(1);
      expect(sessionRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'finished',
          finalization: { jobId: 'job-new', state: 'queued', updatedAt: expect.any(String) },
        })
      );
    });

    it('records the vault paths sent with a retry after a failed finalization', async () => {
      sessionRepository.findById.mockResolvedValue(finished('failed'));
      sessionRepository.save.mockResolvedValue(undefined);

      await handler.handle({ ...command, vaultPaths: ['A.md', 'Dossier/B.md'] });

      expect(sessionRepository.save).toHaveBeenCalledTimes(1);
      expect(sessionRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'finished', vaultPaths: ['A.md', 'Dossier/B.md'] })
      );
    });

    it('keeps the recorded vault paths when a retry after a failed finalization has none', async () => {
      sessionRepository.findById.mockResolvedValue({
        ...finished('failed'),
        vaultPaths: ['Ancien.md'],
      });
      sessionRepository.save.mockResolvedValue(undefined);

      await handler.handle(command);

      expect(sessionRepository.save).toHaveBeenCalledTimes(1);
      expect(sessionRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'finished', vaultPaths: ['Ancien.md'] })
      );
    });

    it('still refuses a finished session that has no finalization record', async () => {
      sessionRepository.findById.mockResolvedValue({ ...baseSession, status: 'finished' });

      await expect(handler.handle(command)).rejects.toThrow('Cannot finish session');
    });
  });

  it('should finish a valid session', async () => {
    sessionRepository.findById.mockResolvedValue({ ...baseSession });
    sessionRepository.save.mockResolvedValue(undefined);

    const command: FinishSessionCommand = {
      sessionId: 'session-1',
      notesProcessed: 5,
      assetsProcessed: 2,
    };

    const result = await handler.handle(command);

    expect(sessionRepository.findById).toHaveBeenCalledWith('session-1');
    expect(sessionRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'session-1',
        status: 'finished',
        notesProcessed: 5,
        assetsProcessed: 2,
      })
    );
    expect(result).toEqual({
      sessionId: 'session-1',
      success: true,
      finalizationJobId: 'job-new',
    });
    const infoLogs = logger.getByLevel('info');
    expect(infoLogs).toHaveLength(1);
    expect(infoLogs[0].message).toBe('Session finished successfully');
  });

  it('writes the queued finalization in the same save as the finished status', async () => {
    sessionRepository.findById.mockResolvedValue({ ...baseSession });
    sessionRepository.save.mockResolvedValue(undefined);

    await handler.handle({ sessionId: 'session-1', notesProcessed: 5, assetsProcessed: 2 });

    expect(sessionRepository.save).toHaveBeenCalledTimes(1);
    expect(sessionRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'finished',
        finalization: { jobId: 'job-new', state: 'queued', updatedAt: expect.any(String) },
      })
    );
  });

  describe('vault paths sent with the finish', () => {
    it('records the vault paths on the session, in the same save as the finished status', async () => {
      sessionRepository.findById.mockResolvedValue({ ...baseSession });
      sessionRepository.save.mockResolvedValue(undefined);

      await handler.handle({
        sessionId: 'session-1',
        notesProcessed: 1,
        assetsProcessed: 0,
        vaultPaths: ['A.md', 'Dossier/B.md'],
      });

      expect(sessionRepository.save).toHaveBeenCalledTimes(1);
      expect(sessionRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'finished', vaultPaths: ['A.md', 'Dossier/B.md'] })
      );
    });

    it('records the confirmation of a mass deletion', async () => {
      sessionRepository.findById.mockResolvedValue({ ...baseSession });
      sessionRepository.save.mockResolvedValue(undefined);

      await handler.handle({
        sessionId: 'session-1',
        notesProcessed: 0,
        assetsProcessed: 0,
        allowMassDelete: true,
      });

      expect(sessionRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ allowMassDelete: true })
      );
    });

    it('records an empty vault path list as such, not as missing vault paths', async () => {
      sessionRepository.findById.mockResolvedValue({ ...baseSession });
      sessionRepository.save.mockResolvedValue(undefined);

      await handler.handle({
        sessionId: 'session-1',
        notesProcessed: 0,
        assetsProcessed: 0,
        vaultPaths: [],
      });

      expect(sessionRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'finished', vaultPaths: [] })
      );
    });

    it('leaves the vault paths undefined when the client sent none', async () => {
      sessionRepository.findById.mockResolvedValue({ ...baseSession });
      sessionRepository.save.mockResolvedValue(undefined);

      await handler.handle({ sessionId: 'session-1', notesProcessed: 1, assetsProcessed: 0 });

      const saved = sessionRepository.save.mock.calls[0][0] as Session;
      expect(saved.vaultPaths).toBeUndefined();
    });
  });

  describe('unchanged asset hashes sent with the finish', () => {
    it('records the hashes on the session, in the same save as the finished status', async () => {
      sessionRepository.findById.mockResolvedValue({ ...baseSession });
      sessionRepository.save.mockResolvedValue(undefined);

      await handler.handle({
        sessionId: 'session-1',
        notesProcessed: 1,
        assetsProcessed: 0,
        unchangedAssetHashes: ['h1', 'h2'],
      });

      expect(sessionRepository.save).toHaveBeenCalledTimes(1);
      expect(sessionRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'finished', unchangedAssetHashes: ['h1', 'h2'] })
      );
    });

    it('records an empty list as such, not as a missing list', async () => {
      sessionRepository.findById.mockResolvedValue({ ...baseSession });
      sessionRepository.save.mockResolvedValue(undefined);

      await handler.handle({
        sessionId: 'session-1',
        notesProcessed: 1,
        assetsProcessed: 0,
        unchangedAssetHashes: [],
      });

      expect(sessionRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'finished', unchangedAssetHashes: [] })
      );
    });

    it('leaves the hashes undefined when the client sent none', async () => {
      sessionRepository.findById.mockResolvedValue({ ...baseSession });
      sessionRepository.save.mockResolvedValue(undefined);

      await handler.handle({ sessionId: 'session-1', notesProcessed: 1, assetsProcessed: 0 });

      const saved = sessionRepository.save.mock.calls[0][0] as Session;
      expect(saved.unchangedAssetHashes).toBeUndefined();
    });
  });

  it('should throw SessionNotFoundError if session does not exist', async () => {
    sessionRepository.findById.mockResolvedValue(null);

    const command: FinishSessionCommand = {
      sessionId: 'not-found',
      notesProcessed: 1,
      assetsProcessed: 1,
    };

    await expect(handler.handle(command)).rejects.toBeInstanceOf(Error);
    const errorLogs = logger.getByLevel('error');
    expect(errorLogs).toHaveLength(1);
    expect(errorLogs[0].message).toBe('Finish failed: session not found');
  });

  it('should throw SessionInvalidError if session is already finished', async () => {
    sessionRepository.findById.mockResolvedValue({ ...baseSession, status: 'finished' });

    const command: FinishSessionCommand = {
      sessionId: 'session-1',
      notesProcessed: 1,
      assetsProcessed: 1,
    };

    await expect(handler.handle(command)).rejects.toBeInstanceOf(Error);
    const errorLogs = logger.getByLevel('error');
    expect(errorLogs).toHaveLength(1);
    expect(errorLogs[0].message).toBe('Finish failed: invalid session status');
  });

  it('should throw SessionInvalidError if session is aborted', async () => {
    sessionRepository.findById.mockResolvedValue({ ...baseSession, status: 'aborted' });

    const command: FinishSessionCommand = {
      sessionId: 'session-1',
      notesProcessed: 1,
      assetsProcessed: 1,
    };

    await expect(handler.handle(command)).rejects.toBeInstanceOf(Error);
    const errorLogs = logger.getByLevel('error');
    expect(errorLogs).toHaveLength(1);
    expect(errorLogs[0].message).toBe('Finish failed: invalid session status');
  });

  it('should update updatedAt to a recent date', async () => {
    const session = { ...baseSession };
    sessionRepository.findById.mockResolvedValue(session);
    sessionRepository.save.mockResolvedValue(undefined);

    const command: FinishSessionCommand = {
      sessionId: 'session-1',
      notesProcessed: 3,
      assetsProcessed: 4,
    };

    const before = new Date();
    await handler.handle(command);
    const after = new Date();

    expect(session.updatedAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(session.updatedAt.getTime()).toBeLessThanOrEqual(after.getTime());
  });

  it('should work without a logger', async () => {
    handler = new FinishSessionHandler(sessionRepository, undefined);
    sessionRepository.findById.mockResolvedValue({ ...baseSession });
    sessionRepository.save.mockResolvedValue(undefined);

    const command: FinishSessionCommand = {
      sessionId: 'session-1',
      notesProcessed: 2,
      assetsProcessed: 2,
    };

    const result = await handler.handle(command);
    expect(result).toEqual({ sessionId: 'session-1', success: true });
  });
});
