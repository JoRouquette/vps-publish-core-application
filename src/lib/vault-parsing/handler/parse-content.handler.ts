import {
  type CancellationPort,
  type CollectedNote,
  type LoggerPort,
  type Mapper,
  type PerformanceTrackerPort,
  type PublishableNote,
  stripObsidianComments,
} from '@core-domain';

import { type CommandHandler } from '../../common/command-handler';
import { YieldScheduler } from '../../utils/concurrency.util';
import { type DetectAssetsService } from '../services/detect-assets.service';
import { type DetectLeafletBlocksService } from '../services/detect-leaflet-blocks.service';
import { type NormalizeFrontmatterService } from '../services/normalize-frontmatter.service';
import { type RemoveNoPublishingMarkerService } from '../services/remove-no-publishing-marker.service';
import { type RenderInlineDataviewService } from '../services/render-inline-dataview.service';
import { type EvaluateIgnoreRulesHandler } from './evaluate-ignore-rules.handler';

export class ParseContentHandler implements CommandHandler<CollectedNote[], PublishableNote[]> {
  constructor(
    private readonly normalizeFrontmatterService: NormalizeFrontmatterService,
    private readonly evaluateIgnoreRulesHandler: EvaluateIgnoreRulesHandler,
    private readonly noteMapper: Mapper<CollectedNote, PublishableNote>,
    private readonly inlineDataviewRenderer: RenderInlineDataviewService,
    private readonly leafletBlocksDetector: DetectLeafletBlocksService,
    private readonly removeNoPublishingMarkerService: RemoveNoPublishingMarkerService,
    private readonly assetsDetector: DetectAssetsService,
    private readonly logger: LoggerPort,
    private readonly dataviewProcessor?: (
      notes: PublishableNote[],
      cancellation?: CancellationPort
    ) => Promise<PublishableNote[]>,
    private readonly perfTracker?: PerformanceTrackerPort,
    private readonly cancellation?: CancellationPort
  ) {}

  async handle(notes: CollectedNote[]): Promise<PublishableNote[]> {
    const spanId = this.perfTracker?.startSpan('parse-content-full', { notesCount: notes.length });

    this.logger?.debug('ParseContentHandler.handle() called', {
      inputNotesCount: notes.length,
    });

    // Check for cancellation before starting
    this.cancellation?.throwIfCancelled();

    const yieldScheduler = new YieldScheduler(15, 30); // Yield every 15 notes or 30ms (more aggressive)

    // Step 0: Remove Obsidian comments first, so their text and the assets they cite
    // never reach any later step nor the payload sent to the API.
    const uncommentedNotes = notes.map((note) => ({
      ...note,
      content: stripObsidianComments(note.content),
    }));

    // Step 1: Normalize frontmatter
    this.cancellation?.throwIfCancelled();
    let stepSpan = this.perfTracker?.startSpan('normalize-frontmatter');
    let normalizedNotes: CollectedNote[] =
      this.normalizeFrontmatterService.process(uncommentedNotes);
    this.perfTracker?.endSpan(stepSpan!, { notesProcessed: normalizedNotes.length });

    this.logger?.debug('Frontmatter normalized', {
      notesCount: normalizedNotes.length,
    });

    await yieldScheduler.maybeYield();

    // Step 2: Convert to PublishableNote
    this.cancellation?.throwIfCancelled();
    stepSpan = this.perfTracker?.startSpan('map-to-publishable');
    const converted = normalizedNotes.map((note) => this.noteMapper.map(note));
    this.perfTracker?.endSpan(stepSpan!, { notesProcessed: converted.length });

    this.logger?.debug('Notes converted to PublishableNote', {
      notesCount: converted.length,
    });

    await yieldScheduler.maybeYield();

    // Step 3: Evaluate ignore rules
    this.cancellation?.throwIfCancelled();
    stepSpan = this.perfTracker?.startSpan('evaluate-ignore-rules');
    let publishableNotes = (await this.evaluateIgnoreRulesHandler.handle(converted))
      .map((note) => {
        if (note.eligibility?.isPublishable) {
          return note;
        }
        return undefined;
      })
      .filter((n): n is PublishableNote => n !== undefined);
    this.perfTracker?.endSpan(stepSpan!, {
      publishableCount: publishableNotes.length,
      ignoredCount: converted.length - publishableNotes.length,
    });

    this.logger?.debug('Ignore rules evaluated', {
      publishableNotesCount: publishableNotes.length,
      ignoredCount: converted.length - publishableNotes.length,
    });

    await yieldScheduler.maybeYield();

    // Step 4: Remove no-publishing markers early
    this.cancellation?.throwIfCancelled();
    stepSpan = this.perfTracker?.startSpan('remove-no-publishing-markers-pre');
    publishableNotes = this.removeNoPublishingMarkerService.process(publishableNotes);
    this.perfTracker?.endSpan(stepSpan!, { notesProcessed: publishableNotes.length });

    this.logger?.debug('^no-publishing markers pre-processed', {
      notesCount: publishableNotes.length,
    });

    await yieldScheduler.maybeYield();

    // Step 5: Process Dataview blocks (async, potentially slow)
    if (this.dataviewProcessor) {
      this.cancellation?.throwIfCancelled();
      stepSpan = this.perfTracker?.startSpan('dataview-blocks-process');

      this.logger?.debug('Processing Dataview blocks', {
        notesCount: publishableNotes.length,
        notesWithDataview: publishableNotes.filter((n) => n.content.includes('```dataview')).length,
      });

      publishableNotes = await this.dataviewProcessor(publishableNotes, this.cancellation);
      this.perfTracker?.endSpan(stepSpan!, { notesProcessed: publishableNotes.length });

      this.logger?.debug('Dataview blocks processed', {
        notesCount: publishableNotes.length,
      });

      await yieldScheduler.maybeYield();
    }

    // Step 6: Remove no-publishing markers after Dataview rendering
    this.cancellation?.throwIfCancelled();
    stepSpan = this.perfTracker?.startSpan('remove-no-publishing-markers-post-dataview');
    publishableNotes = this.removeNoPublishingMarkerService.process(publishableNotes);
    this.perfTracker?.endSpan(stepSpan!, { notesProcessed: publishableNotes.length });

    await yieldScheduler.maybeYield();

    // Step 7: Leaflet blocks
    this.cancellation?.throwIfCancelled();
    stepSpan = this.perfTracker?.startSpan('detect-leaflet-blocks');
    publishableNotes = this.leafletBlocksDetector.process(publishableNotes);
    this.perfTracker?.endSpan(stepSpan!, { notesProcessed: publishableNotes.length });

    await yieldScheduler.maybeYield();

    // Step 8: Detect uploadable assets after Dataview/DataviewJS rendering has converged in note content.
    // Invariant:
    // - this step may look at inline Dataview rendered content to discover assets
    // - it must not become a second routing/rendering pipeline
    // - final HTML URL canonicalization remains backend-owned
    this.cancellation?.throwIfCancelled();
    stepSpan = this.perfTracker?.startSpan('detect-assets');
    publishableNotes = publishableNotes.map((note) => ({
      ...note,
      assets: this.assetsDetector.detectForContentOverride(
        note,
        this.inlineDataviewRenderer.renderContent(note.content, note.frontmatter)
      ),
    }));
    this.perfTracker?.endSpan(stepSpan!, { notesProcessed: publishableNotes.length });

    await yieldScheduler.maybeYield();

    this.logger?.debug('Deterministic note transforms deferred to API finalization', {
      notesCount: publishableNotes.length,
    });

    this.perfTracker?.endSpan(spanId!, {
      totalNotesProcessed: publishableNotes.length,
    });

    return publishableNotes;
  }
}
