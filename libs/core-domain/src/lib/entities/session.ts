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
  /** Links left without a target on the pages rendered by this publication. Capped list. */
  brokenLinks?: { count: number; items: BrokenLink[] };
}

export interface BrokenLink {
  /** Route of the page that holds the link. */
  page: string;
  target: string;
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
  /**
   * Custom index contents read from production by the finalization, for the index notes that
   * the session did not send. A replay reads them here.
   */
  reusedIndexContents?: { folder: string; vaultPath: string; html: string }[];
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
  /** The publisher confirmed a publication that removes a large share of the published pages. */
  allowMassDelete?: boolean;
  /**
   * `contentRevision` of production when the session was created. The promotion refuses the
   * session if production changed since. Undefined (older session, no revision yet): no check.
   */
  baseRevision?: string;
  /**
   * Id of the publication key that created the session (`default` for `API_KEY`, else the id of
   * its `API_KEYS` entry). Undefined for an older session.
   */
  apiClientId?: string;
  /** Set once the session is finished and its finalization job is queued. */
  finalization?: SessionFinalization;
}
