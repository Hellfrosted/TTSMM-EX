import {
	compareModDataAuthors,
	compareModDataDisplayId,
	compareModDataDisplayName,
	type DisplayModData,
	getModDataDisplayId,
	getModDataDisplayName,
	type MainCollectionConfig,
	MainColumnTitles
} from 'model';
import { getCollectionSelectionState, setVisibleCollectionRowsSelected } from 'renderer/collection-mod-selection';
import { measurePerf } from 'renderer/perf';
import type { MainSortState } from 'renderer/state/main-collection-table-store';
import {
	ALL_MAIN_COLUMN_TITLES,
	getActiveMainColumnTitles,
	getColumnWidths,
	getResponsiveMainColumnTitles
} from './main-collection-table-layout';

interface MainCollectionTableModelInput {
	config?: MainCollectionConfig;
	autoColumnWidths?: Record<string, number>;
	availableTableWidth?: number;
}

interface MainCollectionTableModel {
	manuallyActiveColumnTitles: MainColumnTitles[];
	activeColumnTitles: MainColumnTitles[];
	hiddenColumnTitles: MainColumnTitles[];
	resolvedColumnWidths: Record<string, number>;
}

type MainCollectionSortOrder = 'ascend' | 'descend' | null | undefined;

export type MainCollectionSorter =
	| ((a: DisplayModData, b: DisplayModData, sortOrder?: MainCollectionSortOrder) => number)
	| {
			compare?: (a: DisplayModData, b: DisplayModData, sortOrder?: MainCollectionSortOrder) => number;
	  }
	| undefined;

interface MainCollectionSortableColumn {
	title: string;
	sorter?: MainCollectionSorter;
}

export function createMainCollectionTableModel({
	config,
	autoColumnWidths,
	availableTableWidth = 0
}: MainCollectionTableModelInput): MainCollectionTableModel {
	const manuallyActiveColumnTitles = getActiveMainColumnTitles(config);
	const activeColumnTitles = getResponsiveMainColumnTitles(config, availableTableWidth);
	const activeColumnTitleSet = new Set(manuallyActiveColumnTitles);
	const hiddenColumnTitles = ALL_MAIN_COLUMN_TITLES.filter((columnTitle) => !activeColumnTitleSet.has(columnTitle));
	const resolvedColumnWidths = getColumnWidths(config, autoColumnWidths, availableTableWidth);

	return {
		manuallyActiveColumnTitles,
		activeColumnTitles,
		hiddenColumnTitles,
		resolvedColumnWidths
	};
}

export function getMainCollectionSorterCompare(sorter: MainCollectionSorter) {
	if (typeof sorter === 'function') {
		return sorter;
	}

	if (sorter && typeof sorter === 'object' && 'compare' in sorter && typeof sorter.compare === 'function') {
		return sorter.compare;
	}

	return undefined;
}

export function getMainCollectionDefaultSortState(columns: MainCollectionSortableColumn[], currentSortState: MainSortState) {
	if (columns.some((column) => column.title === currentSortState.columnTitle && getMainCollectionSorterCompare(column.sorter))) {
		return currentSortState;
	}

	const nameColumnTitle: string = MainColumnTitles.NAME;
	const defaultColumn =
		columns.find((column) => column.title === nameColumnTitle && getMainCollectionSorterCompare(column.sorter)) ??
		columns.find((column) => getMainCollectionSorterCompare(column.sorter));

	return defaultColumn ? { columnTitle: defaultColumn.title, order: 'ascend' as const } : currentSortState;
}

type MainCollectionCompare = NonNullable<ReturnType<typeof getMainCollectionSorterCompare>>;

interface SortOrderCacheEntry {
	sorted: DisplayModData[];
	fingerprints: Map<DisplayModData, string>;
	// Position of each row within `sorted`; a cache hit additionally requires
	// the incoming rows to appear in this relative order, so reordered inputs
	// (whose stable-sort tie order would differ) fall through to a full sort.
	positions: Map<DisplayModData, number>;
	// Equal-key group id per row within `sorted` (adjacent equal rows share an
	// id), so descending derivation needs no comparator calls.
	runIds: Map<DisplayModData, number>;
}

// Ascending orders for the comparators whose inputs are cheap to fingerprint.
// Rows keep identity between keystrokes (filtering only subsets the session
// array), so repeat sorts — any subset, either direction — can reuse the
// cached order while every row's fingerprint still matches. Anything else
// (unknown sorter, missing/changed row) takes the plain comparator sort.
const sortOrderCaches = new Map<MainCollectionCompare, SortOrderCacheEntry>();
const SORTER_FINGERPRINTS = new Map<MainCollectionCompare, (row: DisplayModData) => string>([
	[compareModDataDisplayName, (row) => getModDataDisplayName(row) ?? ''],
	[compareModDataDisplayId, (row) => `${row.workshopID !== undefined ? 'workshop:' : 'local:'}${getModDataDisplayId(row) ?? ''}`],
	[compareModDataAuthors, (row) => (row.authors ? JSON.stringify(row.authors) : '')]
]);

// Descending order of a stable ascending sort: reverse, then restore each
// equal-key run to its original relative order (a negated comparator keeps
// equal elements in input order under a stable sort).
function descendingFromAscending(ascending: DisplayModData[], runIds: Map<DisplayModData, number>): DisplayModData[] {
	const descending = ascending.toReversed();
	let runStart = 0;
	for (let i = 1; i <= descending.length; i += 1) {
		if (i === descending.length || runIds.get(descending[i - 1]) !== runIds.get(descending[i])) {
			for (let lo = runStart, hi = i - 1; lo < hi; lo += 1, hi -= 1) {
				const tmp = descending[lo];
				descending[lo] = descending[hi];
				descending[hi] = tmp;
			}
			runStart = i;
		}
	}
	return descending;
}

function computeRunIds(sorted: DisplayModData[], compare: MainCollectionCompare): Map<DisplayModData, number> {
	const runIds = new Map<DisplayModData, number>();
	let runId = 0;
	for (let i = 0; i < sorted.length; i += 1) {
		if (i > 0 && compare(sorted[i - 1], sorted[i], 'ascend') !== 0) {
			runId += 1;
		}
		runIds.set(sorted[i], runId);
	}
	return runIds;
}

function isCacheHit(cached: SortOrderCacheEntry, rows: DisplayModData[], fingerprintOf: (row: DisplayModData) => string) {
	let lastPosition = -1;
	for (const row of rows) {
		if (cached.fingerprints.get(row) !== fingerprintOf(row)) {
			return false;
		}
		const position = cached.positions.get(row);
		if (position === undefined || position <= lastPosition) {
			return false;
		}
		lastPosition = position;
	}
	return true;
}

export function sortMainCollectionRows(rows: DisplayModData[], columns: MainCollectionSortableColumn[], sortState: MainSortState) {
	return measurePerf(
		'collection.table.sortRows',
		() => {
			const column = columns.find((candidate) => candidate.title === sortState.columnTitle);
			const compare = getMainCollectionSorterCompare(column?.sorter);
			if (!compare) {
				return rows;
			}

			const direction = sortState.order === 'ascend' ? 1 : -1;
			const fingerprintOf = SORTER_FINGERPRINTS.get(compare);
			if (fingerprintOf) {
				const cached = sortOrderCaches.get(compare);
				if (cached && isCacheHit(cached, rows, fingerprintOf)) {
					const memberSet = new Set(rows);
					const ascending = cached.sorted.filter((row) => memberSet.has(row));
					return direction === 1 ? ascending : descendingFromAscending(ascending, cached.runIds);
				}
				const sorted = rows.toSorted((left, right) => compare(left, right, 'ascend'));
				const runIds = computeRunIds(sorted, compare);
				sortOrderCaches.set(compare, {
					sorted,
					fingerprints: new Map(rows.map((row) => [row, fingerprintOf(row)])),
					positions: new Map(sorted.map((row, index) => [row, index])),
					runIds
				});
				return direction === 1 ? sorted : descendingFromAscending(sorted, runIds);
			}

			return rows.toSorted((left, right) => direction * compare(left, right, sortState.order));
		},
		{
			rows: rows.length,
			column: sortState.columnTitle,
			order: sortState.order
		}
	);
}

export function getMainCollectionSelectionModel(collectionMods: string[], visibleRows: DisplayModData[]) {
	const selectionState = getCollectionSelectionState(collectionMods, visibleRows);

	return {
		...selectionState,
		getNextCollectionMods: (selected: boolean) => setVisibleCollectionRowsSelected(collectionMods, visibleRows, selected)
	};
}
