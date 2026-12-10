import type { BlockLookupIndexSource, BlockLookupIndexStats, BlockLookupRecord, PersistedBlockLookupIndex } from 'shared/block-lookup';
import type { BlockLookupSourceRecord } from './block-lookup-source-discovery';

interface ChangedBlockLookupIndexTask {
	source: BlockLookupSourceRecord;
	existingSource?: BlockLookupIndexSource;
	reusedRecords?: undefined;
}

interface ReusedBlockLookupIndexTask {
	source: BlockLookupSourceRecord;
	existingSource: BlockLookupIndexSource;
	reusedRecords: BlockLookupRecord[];
}

type BlockLookupIndexTask = ChangedBlockLookupIndexTask | ReusedBlockLookupIndexTask;

interface BlockLookupIndexPlan {
	removed: number;
	tasks: BlockLookupIndexTask[];
}

export function createBlockLookupIndexStats(
	index: PersistedBlockLookupIndex,
	scanned = 0,
	skipped = 0,
	removed = 0,
	updatedBlocks = 0
): BlockLookupIndexStats {
	let renderedPreviews = 0;
	for (const record of index.records) {
		if (record.renderedPreview) {
			renderedPreviews += 1;
		}
	}

	return {
		sources: index.sources.length,
		scanned,
		skipped,
		removed,
		blocks: index.records.length,
		updatedBlocks,
		renderedPreviewsEnabled: index.renderedPreviewsEnabled,
		renderedPreviews,
		unavailablePreviews: index.renderedPreviewsEnabled ? Math.max(0, index.records.length - renderedPreviews) : 0,
		builtAt: index.builtAt || undefined
	};
}

export function createBlockLookupSourceIndexRecord(source: BlockLookupSourceRecord): BlockLookupIndexSource {
	return {
		sourcePath: source.sourcePath,
		workshopId: source.workshopId,
		modTitle: source.modTitle,
		sourceKind: source.sourceKind,
		size: source.size,
		mtimeMs: source.mtimeMs
	};
}

function sourceMatches(
	existingSource: BlockLookupIndexSource | undefined,
	source: BlockLookupSourceRecord
): existingSource is BlockLookupIndexSource {
	return (
		!!existingSource &&
		existingSource.size === source.size &&
		existingSource.mtimeMs === source.mtimeMs &&
		existingSource.sourceKind === source.sourceKind &&
		existingSource.workshopId === source.workshopId &&
		existingSource.modTitle === source.modTitle
	);
}

export function createBlockLookupIndexPlan(
	existingIndex: PersistedBlockLookupIndex,
	sources: BlockLookupSourceRecord[],
	forceRebuild = false
): BlockLookupIndexPlan {
	const existingSourceMap = new Map(existingIndex.sources.map((source) => [source.sourcePath, source]));
	const existingRecordsBySource = new Map<string, BlockLookupRecord[]>();
	(existingIndex.sourceRecords ?? existingIndex.records).forEach((record) => {
		const records = existingRecordsBySource.get(record.sourcePath) || [];
		records.push(record);
		existingRecordsBySource.set(record.sourcePath, records);
	});

	const tasks = sources.map((source) => {
		const existingSource = existingSourceMap.get(source.sourcePath);
		if (!forceRebuild && sourceMatches(existingSource, source)) {
			return {
				source,
				existingSource,
				reusedRecords: existingRecordsBySource.get(source.sourcePath) || []
			};
		}
		return existingSource ? { source, existingSource } : { source };
	});
	const seenSourcePaths = new Set(sources.map((source) => source.sourcePath));
	const removed = existingIndex.sources.filter((source) => !seenSourcePaths.has(source.sourcePath)).length;

	return {
		removed,
		tasks
	};
}
