import { Effect } from 'effect';
import path from 'path';
import { describe, expect, it, vi } from 'vite-plus/test';
import { createBlockLookupIndexBuildPolicy } from '../../main/block-lookup-index-build-policy';
import type { BlockLookupSourceRecord } from '../../main/block-lookup-source-discovery';
import { BLOCK_LOOKUP_INDEX_VERSION, type BlockLookupRecord, type BlockLookupSourceKind } from '../../shared/block-lookup';

function createSource(sourcePath: string, sourceKind: BlockLookupSourceKind, size: number, mtimeMs: number): BlockLookupSourceRecord {
	return {
		modTitle: 'Flaggship Industries',
		mtimeMs,
		size,
		sourceKind,
		sourcePath: path.normalize(sourcePath),
		workshopId: '3429943957'
	};
}

describe('block lookup index build policy', () => {
	it('does not cache a source when extraction did not return a result', async () => {
		const source = createSource('/mods/failing.bundle', 'bundle', 10, 20);
		const index = {
			version: BLOCK_LOOKUP_INDEX_VERSION,
			builtAt: '',
			renderedPreviewsEnabled: false,
			sources: [],
			records: []
		};
		const indexer = vi.fn<
			(sources: readonly BlockLookupSourceRecord[]) => Effect.Effect<{ recordsBySourcePath: Map<string, BlockLookupRecord[]> }>
		>(() => Effect.succeed({ recordsBySourcePath: new Map() }));
		const first = await Effect.runPromise(
			createBlockLookupIndexBuildPolicy(index, [source], false, {
				indexBlockLookupSources: indexer
			})
		);
		expect(first.index.sources).toEqual([]);
		await Effect.runPromise(
			createBlockLookupIndexBuildPolicy(first.index, [source], false, {
				indexBlockLookupSources: indexer
			})
		);
		expect(indexer).toHaveBeenCalledTimes(2);
	});
});
