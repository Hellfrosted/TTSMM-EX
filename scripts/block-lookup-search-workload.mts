// Representative workload for fast-anything: Block Lookup search over a synthetic
// persisted index, exercising the same warm-search path the IPC handler uses per
// keystroke (createWarmBlockLookupSearchIndex once, then
// searchWarmBlockLookupRecordMatches per query).
//
// Usage: node --import=./scripts/fast-anything-register.mjs ./scripts/block-lookup-search-workload.mts
// Env: FA_WORKLOAD_RECORDS (default 20000), FA_WORKLOAD_SECONDS (default 12)

import { BLOCK_LOOKUP_INDEX_VERSION, type BlockLookupRecord, type PersistedBlockLookupIndex } from '../src/shared/block-lookup';
import {
	createWarmBlockLookupSearchIndex,
	searchBlockLookupRecordMatches,
	searchWarmBlockLookupRecordMatches
} from '../src/main/block-lookup-search';

import { createPick, runTimedLoop, seededRandom } from './workload-shared';

const MOD_TITLES = [
	'Better Batteries',
	'HAWKING Mega Pack',
	'laser mods 2',
	"Bob's Blocks",
	'Off_Road_Pack',
	'Caf\u00e9 Racer Techs',
	'\u00fcberTech',
	'TT Packs Mk7',
	'SE Core',
	'GSO+',
	'GeoCorp Weapons',
	'reticule research',
	'Zebra Dynamics',
	'alpha CENTAURI',
	'9Lives Mods',
	'a',
	'A',
	'mod a',
	'Mod B',
	"O'Neil's Garage",
	'big.pack',
	'little pack',
	'Pack 10',
	'Pack 2',
	'v1.2.3 stuff',
	'\u00dcBER',
	'na\u00efve blocks',
	'S\u00e3o Paulo Techs',
	'\u0141\u00f3d\u017a Works',
	'\u0422\u0422 Mods',
	'\u65e5\u672c\u8a9e\u30d1\u30c3\u30af',
	'Vanilla'
];

const CORPS = ['GSO', 'Venture', 'Hawke', 'Better Future', 'GeoCorp', 'Reticule', 'Vanilla'];
const PARTS = [
	'Battery',
	'Laser Blaster',
	'Wheel',
	'Turret',
	'Shield',
	'Rocket',
	'Panel',
	'Hawkeye Cannon',
	'Acid Spray',
	'Flame Cannon',
	'Speeder Wing',
	'Propeller',
	'Drill',
	'Saw',
	'Boost',
	'Antenna',
	'Refinery',
	'Fabricator',
	'Link Beam',
	'GPS Module'
];

function snake(value: string) {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '');
}

function buildSyntheticIndex(recordCount: number): PersistedBlockLookupIndex {
	const rand = seededRandom(0xfa57);
	const pick = createPick(rand);

	const sourceCount = 240;
	// fallow-ignore-next-line complexity -- synthetic index generator; branching mirrors source/record field-shape coverage
	const sources = Array.from({ length: sourceCount }, (_, index) => ({
		sourcePath: index === 0 ? 'StreamingAssets/aa/standalone.json' : `workshop/content/322170/${2500000000 + index}/mod.json`,
		workshopId: index === 0 ? '0' : `${2500000000 + index}`,
		modTitle: index === 0 ? 'Vanilla' : pick(MOD_TITLES),
		sourceKind: (index === 0 ? 'vanilla' : rand() < 0.3 ? 'json' : 'bundle') as BlockLookupRecord['sourceKind'],
		size: 4096 + Math.floor(rand() * 1_000_000),
		mtimeMs: 1_750_000_000_000 + Math.floor(rand() * 100_000_000)
	}));

	// fallow-ignore-next-line complexity -- synthetic record generator; branching mirrors BlockLookupRecord field-shape coverage
	const records: BlockLookupRecord[] = Array.from({ length: recordCount }, (_, index) => {
		const corp = pick(CORPS);
		const part = pick(PARTS);
		const suffix = rand() < 0.25 ? ` Mk${2 + Math.floor(rand() * 9)}` : '';
		const blockName = `${corp} ${part}${suffix}`;
		const internalName = `${snake(corp)}_${snake(part)}_${index}`;
		const source = sources[Math.floor(rand() * sourceCount)];
		return {
			blockName,
			internalName,
			blockId: `${10000 + index}`,
			modTitle: source.modTitle,
			workshopId: source.workshopId,
			sourceKind: source.sourceKind,
			sourcePath: source.sourcePath,
			...(rand() < 0.4 ? { previewBounds: { x: Math.floor(rand() * 5), y: Math.floor(rand() * 3), z: Math.floor(rand() * 5) } } : {}),
			...(rand() < 0.3 ? { renderedPreview: { cacheRelativePath: `previews/${index}.png`, width: 256, height: 256 } } : {}),
			preferredAlias: rand() < 0.5 ? blockName : '',
			fallbackAlias: rand() < 0.3 ? internalName : '',
			spawnCommand: `spawn ${internalName}`,
			fallbackSpawnCommand: rand() < 0.5 ? `spawn ${internalName}_alt` : ''
		};
	});

	return {
		version: BLOCK_LOOKUP_INDEX_VERSION,
		builtAt: '2026-05-04T12:00:00Z',
		renderedPreviewsEnabled: true,
		sources,
		records
	};
}

const QUERIES = [
	'laser',
	'battery',
	'GSO wheel',
	'',
	'  hawke   ',
	'zzzznomatch',
	'caf\u00e9',
	'SE',
	'pack 10',
	'a',
	'Mk7',
	'\u00fcber',
	'laser blaster',
	'wheel a',
	'BETTER FUTURE shield',
	'geocorp_'
];

function main() {
	const recordCount = Number(process.env.FA_WORKLOAD_RECORDS ?? 20_000);
	const durationMs = Number(process.env.FA_WORKLOAD_SECONDS ?? 12) * 1000;

	const index = buildSyntheticIndex(recordCount);
	const warmBuildStartedAt = performance.now();
	const warmIndex = createWarmBlockLookupSearchIndex(index);
	const createWarmMs = performance.now() - warmBuildStartedAt;
	if (!warmIndex) {
		throw new Error('warm index unavailable');
	}

	// Secondary timings: cold searches rebuild the warm index on every call.
	const coldStartedAt = performance.now();
	let coldRows = 0;
	QUERIES.forEach((query, queryIndex) => {
		coldRows += searchBlockLookupRecordMatches(index, query, queryIndex % 7 === 3 ? 50 : undefined).records.length;
	});
	const coldMsPerCall = (performance.now() - coldStartedAt) / QUERIES.length;

	let returnedRows = 0;
	const { elapsedSeconds, iterations } = runTimedLoop(durationMs, (iteration) => {
		const query = QUERIES[iteration % QUERIES.length];
		const limit = iteration % 7 === 3 ? 50 : undefined;
		returnedRows += searchWarmBlockLookupRecordMatches(warmIndex, query, limit).records.length;
	});
	console.log(
		`block-lookup-search-workload: ${iterations} searches over ${recordCount} records in ${elapsedSeconds.toFixed(2)}s (${returnedRows} rows returned)`
	);
	console.log(
		`SECONDARY create_warm_ms=${createWarmMs.toFixed(3)} cold_search_ms=${coldMsPerCall.toFixed(3)} cold_rows=${coldRows}`
	);
}

if (import.meta.main) {
	main();
}
