// Representative workload for autoresearch (segment 4): Main Collection row
// sorting over synthetic rows, exercising sortMainCollectionRows with the same
// comparators the table uses (display name / display id / authors), ascending
// and descending, over varying subsets (as filtering changes the row set
// between keystrokes).
//
// Usage: node --import=./scripts/fast-anything-register.mjs ./scripts/collection-sort-workload.mts
// Env: FA_SORT_ROWS (default 2000), FA_SORT_SECONDS (default 6)

import { sortMainCollectionRows, type MainCollectionSorter } from '../src/renderer/components/collections/main-collection-table-model';
import { compareModDataAuthors, compareModDataDisplayId, compareModDataDisplayName, type ModData } from '../src/model/Mod';
import type { DisplayModData } from '../src/model/CollectionValidation';

function mulberry32(seed: number) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const NAME_PARTS = ['Laser Blaster', 'Battery', 'Turret', 'Wheel', 'Shield', 'Rocket', 'Antenna'];
const PREFIXES = ['', 'GSO', 'Venture', 'Hawke', 'Better Future', 'GeoCorp', 'Reticule', 'ga', 'GA'];
const AUTHORS = ['Ada', 'Bob', 'GA Team', 'ModSmith', 'Nova', 'Seph', 'xXBuilderXx'];

function buildRows(rowCount: number): DisplayModData[] {
	const rand = mulberry32(0xfa57);
	const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)];

	return Array.from({ length: rowCount }, (_, index) => {
		const prefix = pick(PREFIXES);
		const name = `${prefix ? `${prefix} ` : ''}${pick(NAME_PARTS)}`;
		const workshopID = rand() < 0.75 ? BigInt(2_500_000_000 + index * 13) : undefined;
		const mod: ModData = {
			uid: workshopID !== undefined ? `workshop:${workshopID}` : `local:${index}`,
			id: rand() < 0.8 ? name.replace(/\s+/g, '') : null,
			type: workshopID !== undefined ? 'workshop' : 'local',
			name: rand() < 0.92 ? name : undefined,
			authors: Array.from({ length: Math.floor(rand() * 3) }, () => pick(AUTHORS)),
			tags: [],
			workshopID,
			...(rand() < 0.12 ? { overrides: { id: `custom_${index % 97}` } } : {})
		};
		return mod as DisplayModData;
	});
}

interface SortCase {
	columns: { title: string; sorter: MainCollectionSorter }[];
	sortState: { columnTitle: string; order: 'ascend' | 'descend' };
}

const COLUMNS: SortCase['columns'] = [
	{ title: 'Name', sorter: compareModDataDisplayName },
	{ title: 'ID', sorter: compareModDataDisplayId },
	{ title: 'Authors', sorter: compareModDataAuthors }
];

const SORT_CASES: SortCase[] = [
	{ columns: COLUMNS, sortState: { columnTitle: 'Name', order: 'ascend' } },
	{ columns: COLUMNS, sortState: { columnTitle: 'Name', order: 'descend' } },
	{ columns: COLUMNS, sortState: { columnTitle: 'ID', order: 'ascend' } },
	{ columns: COLUMNS, sortState: { columnTitle: 'ID', order: 'descend' } },
	{ columns: COLUMNS, sortState: { columnTitle: 'Authors', order: 'ascend' } },
	{ columns: COLUMNS, sortState: { columnTitle: 'Authors', order: 'descend' } }
];

function orderHash(rows: readonly DisplayModData[]): number {
	let hash = 0;
	for (let i = 0; i < rows.length; i += 1) {
		const uid = rows[i].uid;
		let codeSum = 0;
		for (let j = 0; j < uid.length; j += 1) codeSum += uid.charCodeAt(j);
		hash = (hash + (i + 1) * codeSum) % 1000000007;
	}
	return hash;
}

function main() {
	const rowCount = Number(process.env.FA_SORT_ROWS ?? 2000);
	const durationMs = Number(process.env.FA_SORT_SECONDS ?? 6) * 1000;
	const rows = buildRows(rowCount);
	const subsets: DisplayModData[][] = [
		rows,
		rows.filter((_, i) => i % 2 === 0),
		rows.filter((_, i) => i % 3 !== 0),
		rows.filter((row) => row.uid.startsWith('workshop:'))
	];

	// Semantic drift alarm: hash of every sort case over the full row set.
	let hash = 0;
	for (const sortCase of SORT_CASES) {
		hash = (hash + orderHash(sortMainCollectionRows(rows, sortCase.columns, sortCase.sortState))) % 1000000007;
	}

	const startedAt = performance.now();
	let iterations = 0;
	let checksum = 0;
	const perTitleMs = new Map<string, number>();
	const perTitleCount = new Map<string, number>();
	while (performance.now() - startedAt < durationMs) {
		const subset = subsets[iterations % subsets.length];
		const sortCase = SORT_CASES[iterations % SORT_CASES.length];
		const caseStartedAt = performance.now();
		const sorted = sortMainCollectionRows(subset, sortCase.columns, sortCase.sortState);
		const took = performance.now() - caseStartedAt;
		const title = sortCase.sortState.columnTitle;
		perTitleMs.set(title, (perTitleMs.get(title) ?? 0) + took);
		perTitleCount.set(title, (perTitleCount.get(title) ?? 0) + 1);
		checksum += sorted.length;
		iterations += 1;
	}

	const elapsedSeconds = (performance.now() - startedAt) / 1000;
	console.log(
		`collection-sort-workload: ${iterations} sorts over ${rowCount} rows in ${elapsedSeconds.toFixed(2)}s (checksum ${checksum})`
	);
	console.log(
		`SECONDARY name_ms=${((perTitleMs.get('Name') ?? 0) / Math.max(1, perTitleCount.get('Name') ?? 1)).toFixed(3)} id_ms=${((perTitleMs.get('ID') ?? 0) / Math.max(1, perTitleCount.get('ID') ?? 1)).toFixed(3)} authors_ms=${((perTitleMs.get('Authors') ?? 0) / Math.max(1, perTitleCount.get('Authors') ?? 1)).toFixed(3)} order_hash=${hash}`
	);
}

if (import.meta.main) {
	main();
}
