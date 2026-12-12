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
	it('fails the build naming a changed source with no extracted records', async () => {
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
		await expect(
			Effect.runPromise(
				createBlockLookupIndexBuildPolicy(index, [source], false, {
					indexBlockLookupSources: indexer
				})
			)
		).rejects.toThrow(source.sourcePath);
		// The previous index is unchanged, so a retry re-scans the source.
		await expect(
			Effect.runPromise(
				createBlockLookupIndexBuildPolicy(index, [source], false, {
					indexBlockLookupSources: indexer
				})
			)
		).rejects.toThrow(source.sourcePath);
		expect(indexer).toHaveBeenCalledTimes(2);
	});
});
