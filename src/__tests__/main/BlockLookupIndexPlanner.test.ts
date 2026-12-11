import { Effect } from 'effect';
import { describe, expect, it, vi } from 'vite-plus/test';
import { createBlockLookupIndexBuildPolicy } from '../../main/block-lookup-index-build-policy';
import type { BlockLookupSourceRecord } from '../../main/block-lookup-source-discovery';
import { BLOCK_LOOKUP_INDEX_VERSION, type BlockLookupRecord } from '../../shared/block-lookup';
import { createTestBlockLookupRecord } from './test-utils';

describe('block lookup index planner', () => {
	it('rescans when source metadata changes without a file change', async () => {
		const source = {
			sourcePath: '/mod/file.json',
			sourceKind: 'json' as const,
			workshopId: '1',
			modTitle: 'Old',
			size: 10,
			mtimeMs: 20
		};
		const index = {
			version: BLOCK_LOOKUP_INDEX_VERSION,
			builtAt: 'today',
			renderedPreviewsEnabled: false,
			sources: [source],
			records: []
		};
		const indexer = vi.fn<
			(sources: readonly BlockLookupSourceRecord[]) => Effect.Effect<{ recordsBySourcePath: Map<string, BlockLookupRecord[]> }>
		>((sources) => {
			const recordsBySourcePath = new Map<string, BlockLookupRecord[]>();
			for (const changed of sources) {
				recordsBySourcePath.set(changed.sourcePath, [
					createTestBlockLookupRecord({
						blockName: 'Cab',
						internalName: 'Cab',
						modTitle: changed.modTitle,
						sourceKind: changed.sourceKind,
						sourcePath: changed.sourcePath,
						workshopId: changed.workshopId
					})
				]);
			}
			return Effect.succeed({ recordsBySourcePath });
		});
		const build = await Effect.runPromise(
			createBlockLookupIndexBuildPolicy(index, [{ ...source, modTitle: 'New' }], false, {
				indexBlockLookupSources: indexer
			})
		);
		expect(indexer).toHaveBeenCalledTimes(1);
		expect(build.index.records).toEqual([expect.objectContaining({ modTitle: 'New', sourcePath: '/mod/file.json' })]);
		expect(build.stats.scanned).toBe(1);
	});
});
