import type { CollectedNote } from '@core-domain/entities/collected-note';

import { EvaluateIgnoreRulesHandler } from '../../vault-parsing/handler/evaluate-ignore-rules.handler';
import { ParseContentHandler } from '../../vault-parsing/handler/parse-content.handler';
import { NotesMapper } from '../../vault-parsing/mappers/notes.mapper';
import { DetectAssetsService } from '../../vault-parsing/services/detect-assets.service';
import { DetectLeafletBlocksService } from '../../vault-parsing/services/detect-leaflet-blocks.service';
import { NormalizeFrontmatterService } from '../../vault-parsing/services/normalize-frontmatter.service';
import { RemoveNoPublishingMarkerService } from '../../vault-parsing/services/remove-no-publishing-marker.service';
import { RenderInlineDataviewService } from '../../vault-parsing/services/render-inline-dataview.service';
import { NoopLogger } from '../helpers/fake-logger';

describe('ParseContentHandler - Obsidian comments', () => {
  const logger = new NoopLogger();

  function buildHandler(dataviewProcessor?: (notes: any[], cancellation?: any) => Promise<any[]>) {
    return new ParseContentHandler(
      new NormalizeFrontmatterService(logger),
      new EvaluateIgnoreRulesHandler([], logger),
      new NotesMapper(),
      new RenderInlineDataviewService(logger),
      new DetectLeafletBlocksService(logger),
      new RemoveNoPublishingMarkerService(logger),
      new DetectAssetsService(logger),
      logger,
      dataviewProcessor
    );
  }

  const baseFolder = {
    id: 'folder',
    vaultFolder: 'Vault/Blog',
    routeBase: '/blog',
    vpsId: 'vps',
    ignoredCleanupRuleIds: [],
  };

  function note(content: string): CollectedNote {
    return {
      noteId: 'a',
      title: 'Note A',
      vaultPath: 'Vault/Blog/NoteA.md',
      relativePath: 'NoteA.md',
      content,
      frontmatter: { publish: true } as any,
      folderConfig: baseFolder,
    };
  }

  it('removes inline and multi-line comments but keeps %% inside a code block', async () => {
    const content = [
      'Intro %% texte privé %% visible',
      '%%',
      'bloc privé',
      'sur plusieurs lignes',
      '%%',
      '```',
      '%% dans le code %%',
      '```',
      'Fin',
    ].join('\n');

    const [result] = await buildHandler().handle([note(content)]);

    expect(result.content).not.toContain('texte privé');
    expect(result.content).not.toContain('bloc privé');
    expect(result.content).not.toContain('sur plusieurs lignes');
    expect(result.content).toContain('Intro');
    expect(result.content).toContain('visible');
    expect(result.content).toContain('```\n%% dans le code %%\n```');
    expect(result.content).toContain('Fin');
  });

  it('empties a note that only contains a private comment', async () => {
    const [result] = await buildHandler().handle([note('%% seulement privé %%')]);

    expect(result.content).not.toContain('seulement privé');
    expect(result.content).not.toContain('%%');
    expect(result.content.trim()).toBe('');
  });

  it('does not detect an asset cited only inside a comment', async () => {
    const content =
      'Visible ![[public.png]]\n%%\n![[img.png]]\n%%\nEnd %% ![[inline-secret.png]] %%';

    const [result] = await buildHandler().handle([note(content)]);

    const targets = (result.assets ?? []).map((asset) => asset.target);
    expect(targets).toContain('public.png');
    expect(targets).not.toContain('img.png');
    expect(targets).not.toContain('inline-secret.png');
    expect(result.content).not.toContain('img.png');
    expect(result.content).not.toContain('inline-secret.png');
  });

  it('strips comments before the dataview processor sees the content', async () => {
    const dataviewProcessor = jest.fn(async (notes: any[]) => notes);

    await buildHandler(dataviewProcessor).handle([note('Public %% secret %% text')]);

    expect(dataviewProcessor).toHaveBeenCalledTimes(1);
    const seen = dataviewProcessor.mock.calls[0][0][0].content as string;
    expect(seen).not.toContain('secret');
    expect(seen).not.toContain('%%');
  });
});
