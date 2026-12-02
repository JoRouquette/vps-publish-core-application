export class SessionError extends Error {
  constructor(message: string, ...params: unknown[]) {
    super(message);
    this.name = 'SessionError';
    this.message = message;
    if (params.length > 0) {
      this.message += ' ' + params.map((p) => JSON.stringify(p)).join(' ');
    }
  }
}

export class SessionNotFoundError extends SessionError {
  constructor(sessionId: string) {
    super(`Session with ID ${sessionId} not found`, { sessionId });
    this.name = 'SessionNotFoundError';
  }
}

export class SessionExpiredError extends SessionError {
  constructor(sessionId: string) {
    super(`Session with ID ${sessionId} has expired`, { sessionId });
    this.name = 'SessionExpiredError';
  }
}

/**
 * The notes of an upload batch could not be written to the session storage.
 * Nothing of the batch must be reported as published.
 */
export class SessionNotesStorageError extends SessionError {
  readonly originalError: unknown;
  readonly diskFull: boolean;

  constructor(sessionId: string, originalError: unknown) {
    super(`Could not persist the notes of session ${sessionId}`, { sessionId });
    this.name = 'SessionNotesStorageError';
    this.originalError = originalError;
    this.diskFull = (originalError as { code?: string } | null | undefined)?.code === 'ENOSPC';
  }
}

export class SessionInvalidError extends SessionError {
  constructor(reason: string, sessionId?: string) {
    super(`Session is invalid: ${reason}`, { sessionId: sessionId });
    this.name = 'SessionInvalidError';
  }
}
