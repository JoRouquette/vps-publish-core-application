import { type SessionNotesStoragePort } from '../../publishing/ports/session-notes-storage.port';
import {
  previewPublication,
  type PublicationPreview,
} from '../../publishing/utils/preview-publication.util';
import { type PublicationPageRef } from '../../publishing/utils/summarize-publication-changes.util';
import { type SessionRepository } from '../ports/session.repository';

export type PreviewSessionResult =
  | { status: 'session_not_found' }
  | { status: 'invalid_session_state' }
  | { status: 'ok'; preview: PublicationPreview };

/** What the publication of an open session would change. Reads only. */
export class PreviewSessionHandler {
  constructor(
    private readonly sessionRepository: SessionRepository,
    private readonly notesStorage: Pick<SessionNotesStoragePort, 'loadAll'>,
    private readonly loadPublishedPages: () => Promise<readonly PublicationPageRef[]>
  ) {}

  async handle(sessionId: string, vaultPaths: readonly string[]): Promise<PreviewSessionResult> {
    const session = await this.sessionRepository.findById(sessionId);
    if (!session) return { status: 'session_not_found' };
    if (session.status !== 'pending' && session.status !== 'active') {
      return { status: 'invalid_session_state' };
    }

    // A custom index is published in its folder page, never listed as a page.
    const customIndexes = new Set(
      (session.customIndexConfigs ?? []).map((config) => config.indexFilePath)
    );
    const notes = await this.notesStorage.loadAll(sessionId);
    return {
      status: 'ok',
      preview: previewPublication({
        published: await this.loadPublishedPages(),
        sent: notes.filter((note) => !customIndexes.has(note.vaultPath)),
        vaultPaths,
        ignoredFrontmatterKeys: session.ignoredFrontmatterKeys,
      }),
    };
  }
}
