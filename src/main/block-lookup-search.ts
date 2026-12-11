import { BLOCK_LOOKUP_SEARCH_RESULT_LIMIT, type BlockLookupSearchResult, type PersistedBlockLookupIndex } from 'shared/block-lookup';
import { createBlockLookupIndexStats } from './block-lookup-index-planner';

type BlockLookupSearchRecord = PersistedBlockLookupIndex['records'][number];

interface SearchableBlockLookupRecord {
	record: BlockLookupSearchRecord;
	blob: string;
	blockName: string;
	internalName: string;
	blockId: string;
	deprecated: boolean;
	sortLabel: string;
	// Position in localeCompare(sortLabel) order, assigned by
	// createWarmBlockLookupSearchIndex. Lets search skip per-comparison
	// localeCompare calls; absent on hand-built warm indexes, which fall
	// back to comparing sortLabel directly.
	labelRank?: number;
}

export interface WarmBlockLookupSearchIndex {
	builtAt: string;
	stats: BlockLookupSearchResult['stats'];
	records: SearchableBlockLookupRecord[];
}

export interface BlockLookupRecordSearchResult {
	records: BlockLookupSearchRecord[];
	stats: BlockLookupSearchResult['stats'];
}

function buildSearchBlob(record: BlockLookupSearchRecord) {
	let blob = '';
	const parts = [
		record.blockName,
		record.internalName,
		record.blockId,
		record.modTitle,
		record.workshopId,
		record.preferredAlias,
		record.fallbackAlias,
		record.spawnCommand
	];
	for (const part of parts) {
		if (!part) {
			continue;
		}
		if (blob) {
			blob += ' ';
		}
		blob += part;
	}
	return blob.toLowerCase();
}

export function createWarmBlockLookupSearchIndex(index: PersistedBlockLookupIndex): WarmBlockLookupSearchIndex | null {
	if (!index.builtAt) {
		return null;
	}

	const records: SearchableBlockLookupRecord[] = index.records.map((record) => {
		const blockName = record.blockName.toLowerCase();
		const internalName = record.internalName.toLowerCase();
		const blockId = record.blockId.toLowerCase();
		return {
			record,
			blob: buildSearchBlob(record),
			blockName,
			internalName,
			blockId,
			deprecated: internalName.startsWith('_deprecated_') || blockName.startsWith('deprecated '),
			sortLabel: `${record.modTitle}\0${record.blockName}`
		};
	});
	// Stable: collator-equal labels keep index order, matching the search
	// comparator's tie behavior on the pre-sorted array.
	records.sort((left, right) => left.sortLabel.localeCompare(right.sortLabel));
	records.forEach((record, labelRank) => {
		record.labelRank = labelRank;
	});

	return {
		builtAt: index.builtAt,
		stats: createBlockLookupIndexStats(index),
		records
	};
}

export function searchWarmBlockLookupRecordMatches(
	index: WarmBlockLookupSearchIndex | null,
	query: string,
	limit?: number
): BlockLookupRecordSearchResult {
	if (!index) {
		return {
			records: [],
			stats: null
		};
	}

	const normalizedQuery = query.trim().toLowerCase();
	const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
	// Longest token first: the most selective substring test runs first and
	// short-circuits the rest (includes() is pure, so the order cannot matter).
	tokens.sort((left, right) => right.length - left.length);
	const effectiveLimit = limit ?? (tokens.length > 0 ? BLOCK_LOOKUP_SEARCH_RESULT_LIMIT : undefined);
	const rows: SearchableBlockLookupRecord[] = [];
	for (const record of index.records) {
		if (tokens.every((token) => record.blob.includes(token))) {
			rows.push(record);
		}
	}
	const useLabelRank = rows.every((record) => record.labelRank !== undefined);
	rows.sort((left, right) => {
		const leftRank =
			left.blockName === normalizedQuery ? 0 : left.internalName === normalizedQuery ? 1 : left.blockId === normalizedQuery ? 2 : 3;
		const rightRank =
			right.blockName === normalizedQuery ? 0 : right.internalName === normalizedQuery ? 1 : right.blockId === normalizedQuery ? 2 : 3;
		if (leftRank !== rightRank) {
			return leftRank - rightRank;
		}

		if (left.deprecated !== right.deprecated) {
			return left.deprecated ? 1 : -1;
		}

		// labelRank is only comparable when every record carries one (mixed
		// hand-built indexes fall back to sortLabel, keeping a total order).
		if (useLabelRank) {
			return (left.labelRank ?? 0) - (right.labelRank ?? 0);
		}

		return left.sortLabel.localeCompare(right.sortLabel);
	});

	const limited = effectiveLimit && effectiveLimit > 0 ? rows.slice(0, effectiveLimit) : rows;
	return {
		records: limited.map((record) => record.record),
		stats: index.stats
	};
}

export function searchBlockLookupRecordMatches(
	index: PersistedBlockLookupIndex,
	query: string,
	limit?: number
): BlockLookupRecordSearchResult {
	return searchWarmBlockLookupRecordMatches(createWarmBlockLookupSearchIndex(index), query, limit);
}
