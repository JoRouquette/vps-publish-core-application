import type { CustomIndexConfig } from './custom-index-config';
import type { FinalizationPhase } from './finalization-phase';
import type { IgnoreRule } from './ignore-rule';
import type { SiteLocale } from './manifest';
import type { PipelineSignature } from './pipeline-signature';
import type { PromotionStats } from './promotion-stats';
import type { SanitizationRules } from './sanitization-rules';

export type SessionStatus = 'pending' | 'active' | 'finished' | 'aborted';

export type SessionFinalizationState = 'queued' | 'processing' | 'completed' | 'failed';

/** Outcome of a completed finalization, as returned by the status of the job. */
export interface SessionFinalizationResult {
  notesProcessed: number;
  assetsProcessed: number;
  promotionStats?: PromotionStats;
  /** Unique revision identifier for this publication. */
  contentRevision?: string;
  finalizationTimings?: Partial<Record<FinalizationPhase, number>>;
  /**
   * Set when the publication succeeded but something after the promotion went wrong or does not
   * match (cache invalidation, search index, upload counts). Absent on a clean success.
   */
  warnings?: string[];
}

/**
 * Durable trace of the background finalization of a finished session, so that a restart
 * can resume it and a replayed `finish` returns the same job instead of promoting twice.
 */
export interface SessionFinalization {
  jobId: string;
  state: SessionFinalizationState;
  /** ISO date of the last state change. */
  updatedAt: string;
  /**
   * Number of times the job started processing without the previous run being settled. It is
   * what stops a finalization that kills the process from being resumed at every restart.
   */
  attempts?: number;
  /** Set with the `completed` state only, so that the status survives a restart. */
  result?: SessionFinalizationResult;
  /** Failure message, set with the `failed` state only. */
  error?: string;
}

export interface Session {
  id: string;
  notesPlanned: number;
  assetsPlanned: number;
  notesProcessed: number;
  assetsProcessed: number;
  status: SessionStatus;
  createdAt: Date;
  updatedAt: Date;
  cleanupRules?: SanitizationRules[];
  customIndexConfigs?: CustomIndexConfig[];
  ignoreRules?: IgnoreRule[];
  ignoredTags?: string[];
  /**
   * Frontmatter keys hidden at render time (properties card, inline Dataview queries).
   * They stay in the note data: aliases, tags, SEO fields and routing keep working.
   */
  ignoredFrontmatterKeys?: string[];
  folderDisplayNames?: Record<string, string>;
  /**
   * Site locale for HTML lang attribute and PWA.
   * Resolved from plugin settings before sending.
   */
  locale?: SiteLocale;
  /**
   * Pipeline signature at time of session creation (PHASE 3, PHASE 7)
   * Used to detect render pipeline changes and trigger full re-render
   */
  pipelineSignature?: PipelineSignature;
  /**
   * Mapping of original asset paths to optimized paths (e.g., image.png → image.webp)
   * Used by SessionFinalizerService to update references in rendered HTML
   */
  assetPathMappings?: Record<string, string>;
  deduplicationEnabled?: boolean;
  /**
   * Vault paths (`Folder/Note.md`) of every publishable note of the vault, sent with the finish.
   * The promotion keeps the production pages whose vault path is in this list.
   * Undefined for an older plugin.
   */
  vaultPaths?: string[];
  /**
   * Hashes of the assets that the plugin skipped as already published and still referenced, sent
   * with the finish. The promotion keeps the production assets with these hashes.
   * Undefined for an older plugin: the promotion then keeps every production asset.
   */
  unchangedAssetHashes?: string[];
  /**
   * `contentRevision` of production when the session was created. The promotion refuses the
   * session if production changed since. Undefined (older session, no revision yet): no check.
   */
  baseRevision?: string;
  /** Set once the session is finished and its finalization job is queued. */
  finalization?: SessionFinalization;
}
