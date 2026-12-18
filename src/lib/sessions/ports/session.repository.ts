import { type Session } from '@core-domain';

export interface SessionRepository {
  create(session: Session): Promise<void>;
  findById(id: string): Promise<Session | null>;
  save(session: Session): Promise<void>;
  /** Finished sessions whose finalization did not complete (queued or processing). */
  listFinalizing?(): Promise<Session[]>;
  /** Finished sessions without any finalization record (finished by an older version). */
  listFinishedWithoutFinalization?(): Promise<Session[]>;
}
