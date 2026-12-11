// Representative workload for autoresearch (segment 4): Main Collection row
// sorting over synthetic rows, exercising sortMainCollectionRows with the same
// comparators the table uses (display name / display id / authors), ascending
// and descending, over varying subsets (as filtering changes the row set
// between keystrokes).
//
// Usage: node --import=./scripts/fast-anything-register.mjs ./scripts/collection-sort-workload.mts
// Env: FA_SORT_ROWS (default 2000), FA_SORT_SECONDS (default 6)

import { sortMainCollectionRows, type MainCollectionSorter } from '../src/renderer/components/collections/main-collection-table-model';
import { compareModDataAuthors, compareModDataDisplayId, compareModDataDisplayName, ModType, type ModData } from '../src/model/Mod';
import type { DisplayModData } from '../src/model/CollectionValidation';
import { addToMap, averageMs, createPick, runTimedLoop, seededRandom } from './workload-shared';

const NAME_PARTS = ['Laser Blaster', 'Battery', 'Turret', 'Wheel', 'Shield', 'Rocket', 'Antenna'];
const PREFIXES = ['', 'GSO', 'Venture', 'Hawke', 'Better Future', 'GeoCorp', 'Reticule', 'ga', 'GA'];
const AUTHORS = ['Ada', 'Bob', 'GA Team', 'ModSmith', 'Nova', 'Seph', 'xXBuilderXx'];

function buildRows(rowCount: number): DisplayModData[] {
	const rand = seededRandom(0xfa57);
	const pick = createPick(rand);

	// fallow-ignore-next-line complexity -- synthetic row generator; branching mirrors ModData field-shape coverage
	return Array.from({ length: rowCount }, (_, index) => {
		const prefix = pick(PREFIXES);
		const name = `${prefix ? `${prefix} ` : ''}${pick(NAME_PARTS)}`;
		const workshopID = rand() < 0.75 ? BigInt(2_500_000_000 + index * 13) : undefined;
		const mod: ModData = {
			uid: workshopID !== undefined ? `workshop:${workshopID}` : `local:${index}`,
			id: rand() < 0.8 ? name.replace(/\s+/g, '') : null,
			type: workshopID !== undefined ? ModType.WORKSHOP : ModType.LOCAL,
			name: rand() < 0.92 ? name : undefined,
			authors: Array.from({ length: Math.floor(rand() * 3) }, () => pick(AUTHORS)),
			tags: [],
			workshopID,
			...(rand() < 0.12 ? { overrides: { id: `custom_${index % 97}` } } : {})
		};
		return mod;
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

	let checksum = 0;
	const perTitleMs = new Map<string, number>();
	const perTitleCount = new Map<string, number>();
	// Pair subsets and cases by combined index so every subset x case
	// combination runs (gcd(subsets, cases) would otherwise bias coverage).
	const { elapsedSeconds, iterations } = runTimedLoop(durationMs, (iteration) => {
		const subset = subsets[Math.floor(iteration / SORT_CASES.length) % subsets.length];
		const sortCase = SORT_CASES[iteration % SORT_CASES.length];
		const caseStartedAt = performance.now();
		const sorted = sortMainCollectionRows(subset, sortCase.columns, sortCase.sortState);
		addToMap(perTitleMs, sortCase.sortState.columnTitle, performance.now() - caseStartedAt);
		addToMap(perTitleCount, sortCase.sortState.columnTitle, 1);
		checksum += sorted.length;
	});

	console.log(
		`collection-sort-workload: ${iterations} sorts over ${rowCount} rows in ${elapsedSeconds.toFixed(2)}s (checksum ${checksum})`
	);
	console.log(
		`SECONDARY name_ms=${averageMs(perTitleMs, perTitleCount, 'Name')} id_ms=${averageMs(perTitleMs, perTitleCount, 'ID')} authors_ms=${averageMs(perTitleMs, perTitleCount, 'Authors')} order_hash=${hash}`
	);
}

if (import.meta.main) {
	main();
}
