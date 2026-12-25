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

/**
 * Production changed since the session was created: promoting it would overwrite a more recent
 * publication. The message starts with a stable code the plugin can match on.
 */
export class StaleBaseRevisionError extends SessionError {
  static readonly code = 'STALE_BASE_REVISION';

  constructor(baseRevision: string, productionRevision: string | undefined) {
    super(
      `${StaleBaseRevisionError.code}: the site was published again since this publication ` +
        `started (base ${baseRevision}, production ${productionRevision ?? 'none'}); publish again.`
    );
    this.name = 'StaleBaseRevisionError';
  }
}

/**
 * The promotion would remove too large a share of the published pages. Nothing is promoted; the
 * finish can be sent again with `allowMassDelete`. The message starts with a stable code the
 * plugin matches on.
 */
export class MassDeleteBlockedError extends SessionError {
  static readonly code = 'MASS_DELETE_BLOCKED';

  constructor(removed: number, total: number, emptyVault: boolean) {
    super(
      `${MassDeleteBlockedError.code}: ${removed} of ${total} published pages would be removed` +
        `${emptyVault ? ' (the list of vault notes is empty)' : ''}; nothing was published. ` +
        'Confirm from an up to date plugin, or raise PUBLISH_MAX_DELETE_RATIO on the server ' +
        '(0 disables this guard).'
    );
    this.name = 'MassDeleteBlockedError';
  }
}

export class SessionInvalidError extends SessionError {
  constructor(reason: string, sessionId?: string) {
    super(`Session is invalid: ${reason}`, { sessionId: sessionId });
    this.name = 'SessionInvalidError';
  }
}
