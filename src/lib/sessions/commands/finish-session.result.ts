import type { PromotionStats, SessionFinalizationState } from '@core-domain';

export interface FinishSessionResult {
  sessionId: string;
  success: boolean;
  /** Unique revision identifier for this publication (matches manifest.contentRevision). */
  contentRevision?: string;
  promotionStats?: PromotionStats;
  /** Set when the session was already finished: the finalization job to report, nothing is queued. */
  replayedFinalization?: { jobId: string; state: SessionFinalizationState };
  /**
   * Job id recorded in the session (state queued) by the same save that finished it.
   * The caller queues the finalization with this id so a crash cannot leave a finished session
   * without a finalization record.
   */
  finalizationJobId?: string;
}
