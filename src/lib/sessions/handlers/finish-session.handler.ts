import {
  type LoggerPort,
  type Session,
  SessionInvalidError,
  SessionNotFoundError,
} from '@core-domain';

import { type CommandHandler } from '../../common/command-handler';
import { type IdGeneratorPort } from '../../ports/id-generator.port';
import { type FinishSessionCommand } from '../commands/finish-session.command';
import { type FinishSessionResult } from '../commands/finish-session.result';
import { type SessionRepository } from '../ports/session.repository';

export class FinishSessionHandler implements CommandHandler<
  FinishSessionCommand,
  FinishSessionResult
> {
  private readonly logger?: LoggerPort;

  constructor(
    private readonly sessionRepository: SessionRepository,
    logger?: LoggerPort,
    private readonly idGenerator?: IdGeneratorPort
  ) {
    this.logger = logger?.child({ scope: 'sessions', operation: 'finishSession' });
  }

  async handle(command: FinishSessionCommand): Promise<FinishSessionResult> {
    const logger = this.logger?.child({ sessionId: command.sessionId });

    const session = await this.sessionRepository.findById(command.sessionId);
    if (!session) {
      logger?.error('Finish failed: session not found', {
        sessionId: command.sessionId,
        reason: 'SessionNotFoundError',
        action: 'Verify sessionId or start new session',
      });
      throw new SessionNotFoundError(command.sessionId);
    }

    if (session.status === 'finished' && session.finalization) {
      const { jobId, state } = session.finalization;
      if (state !== 'failed') {
        logger?.info('Finish replayed: finalization already known', {
          sessionId: session.id,
          jobId,
          state,
        });
        return {
          sessionId: session.id,
          success: true,
          replayedFinalization: { jobId, state },
        };
      }

      logger?.info('Finish replayed after a failed finalization: a new job can be queued', {
        sessionId: session.id,
        previousJobId: jobId,
      });
      const finalizationJobId = this.recordQueuedFinalization(session);
      if (!finalizationJobId) {
        return { sessionId: session.id, success: true };
      }

      if (command.vaultPaths !== undefined) {
        session.vaultPaths = command.vaultPaths;
      }
      if (command.unchangedAssetHashes !== undefined) {
        session.unchangedAssetHashes = command.unchangedAssetHashes;
      }
      session.allowMassDelete = command.allowMassDelete;
      session.updatedAt = new Date();
      await this.sessionRepository.save(session);
      return { sessionId: session.id, success: true, finalizationJobId };
    }

    if (session.status === 'aborted' || session.status === 'finished') {
      logger?.error('Finish failed: invalid session status', {
        sessionId: session.id,
        status: session.status,
        validStatuses: ['pending', 'active'],
        reason: 'SessionInvalidError',
        action: 'Can only finish pending or active sessions',
      });
      throw new SessionInvalidError(
        `Cannot finish session with status ${session.status}`,
        session.id
      );
    }

    // Règles métier minimales (à toi de les durcir si besoin)
    session.notesProcessed = command.notesProcessed;
    session.assetsProcessed = command.assetsProcessed;
    // Saved with the finished status, so that a resumed finalization keeps the same pages.
    session.vaultPaths = command.vaultPaths;
    session.unchangedAssetHashes = command.unchangedAssetHashes;
    session.allowMassDelete = command.allowMassDelete;
    session.status = 'finished';
    session.updatedAt = new Date();
    const finalizationJobId = this.recordQueuedFinalization(session);

    await this.sessionRepository.save(session);

    logger?.info('Session finished successfully', {
      sessionId: session.id,
      notesProcessed: session.notesProcessed,
      assetsProcessed: session.assetsProcessed,
      previousStatus: session.status,
    });

    return {
      sessionId: session.id,
      success: true,
      ...(finalizationJobId ? { finalizationJobId } : {}),
    };
  }

  /**
   * Puts a queued finalization with a fresh job id on the session, so that it is written by the
   * same save as the finished status. Without an id generator the record is written later, when
   * the job is queued.
   */
  private recordQueuedFinalization(session: Session): string | undefined {
    if (!this.idGenerator) {
      return undefined;
    }

    const jobId = this.idGenerator.generateId();
    session.finalization = { jobId, state: 'queued', updatedAt: new Date().toISOString() };
    return jobId;
  }
}
