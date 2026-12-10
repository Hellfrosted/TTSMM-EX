// Representative workload for autoresearch (segment 2): collection row filtering
// over synthetic SessionMods-style rows, exercising the per-keystroke paths in
// src/renderer/collection-mod-row-filter.ts (search text + tag filtering).
//
// Usage: node --import=./scripts/fast-anything-register.mjs ./scripts/collection-row-filter-workload.mts
// Env: FA_FILTER_ROWS (default 2000), FA_FILTER_SECONDS (default 6)

import {
	filterCollectionRows,
	filterCollectionRowsByTags,
} from "../src/renderer/collection-mod-row-filter";
import type { ModData, ModType } from "../src/model/Mod";
import { createPick, runTimedLoop, seededRandom } from "./workload-shared";

const NAME_PARTS = [
	"Laser Blaster",
	"Battery",
	"Turret",
	"Wheel",
	"Shield",
	"Rocket Launcher",
	"Refinery",
	"Fabricator",
	"Antenna",
	"Speeder Wing",
	"Drill",
	"Acid Spray",
	"Hawkeye Cannon",
	"Propeller",
	"GPS Module",
	"Link Beam",
];
const NAME_PREFIXES = [
	"GSO",
	"Venture",
	"Hawke",
	"Better Future",
	"GeoCorp",
	"Reticule",
	"",
];
const AUTHORS = [
	"Ada Lovelace",
	"Bob",
	"xXBuilderXx",
	"Terran",
	"ModSmith",
	"GA Team",
	"Seph",
	"Nova",
];
const TAGS = [
	"GSO",
	"Hawkeye",
	"GeoCorp",
	"Better Future",
	"Venture",
	"Reticule Research",
	"Special",
	"he",
	"gc",
	"bf",
	"Weapons",
	"Wheels",
	"Automation",
	"PvP",
	"Updated",
	"QoL",
	" mods ",
	"",
	"Big Pack",
];

function typeFor(roll: number): ModType {
	if (roll < 0.72) return "workshop" as ModType;
	if (roll < 0.9) return "local" as ModType;
	if (roll < 0.96) return "ttqmm" as ModType;
	return "invalid" as ModType;
}

function buildRows(rowCount: number): ModData[] {
	const rand = seededRandom(0xfa57);
	const pick = createPick(rand);

	// fallow-ignore-next-line complexity -- synthetic row generator; branching mirrors ModData field-shape coverage
	return Array.from({ length: rowCount }, (_, index) => {
		const type = typeFor(rand());
		const prefix = pick(NAME_PREFIXES);
		const name = `${prefix ? `${prefix} ` : ""}${pick(NAME_PARTS)}${rand() < 0.2 ? ` Mk${2 + Math.floor(rand() * 9)}` : ""}`;
		const authorCount = Math.floor(rand() * 4);
		const tagCount = Math.floor(rand() * 7);
		const workshopID =
			type === "workshop" ? BigInt(2_500_000_000 + index) : undefined;
		return {
			uid:
				workshopID !== undefined
					? `workshop:${workshopID}`
					: `${type}:${index}`,
			id: rand() < 0.85 ? name.replace(/\s+/g, "") : null,
			type,
			name: rand() < 0.9 ? name : undefined,
			authors: Array.from({ length: authorCount }, () => pick(AUTHORS)),
			tags: Array.from({ length: tagCount }, () => pick(TAGS)),
			workshopID,
			...(rand() < 0.15
				? { overrides: { id: `custom_${index}`, tags: [pick(TAGS)] } }
				: {}),
		};
	});
}

const QUERIES = [
	"laser",
	"gso",
	"better",
	"hawkeye",
	"zzznomatch",
	"wheel",
	"a",
	"Mk7",
	"automation",
	"",
];
const TAGSETS = [
	["GSO"],
	["weapons", "wheels"],
	["hawkeye"],
	["bf", "geocorp"],
	[],
];

function main() {
	const rowCount = Number(process.env.FA_FILTER_ROWS ?? 2000);
	const durationMs = Number(process.env.FA_FILTER_SECONDS ?? 6) * 1000;
	const rows = buildRows(rowCount);

	let returnedRows = 0;
	let searchMs = 0;
	let tagsMs = 0;
	const { elapsedSeconds, iterations } = runTimedLoop(
		durationMs,
		(iteration) => {
			const queryStartedAt = performance.now();
			returnedRows += filterCollectionRows(
				rows,
				QUERIES[iteration % QUERIES.length],
			).length;
			searchMs += performance.now() - queryStartedAt;

			const tagsStartedAt = performance.now();
			returnedRows += filterCollectionRowsByTags(
				rows,
				TAGSETS[iteration % TAGSETS.length],
			).length;
			tagsMs += performance.now() - tagsStartedAt;
		},
	);

	console.log(
		`collection-row-filter-workload: ${iterations} iterations over ${rowCount} rows in ${elapsedSeconds.toFixed(2)}s (${returnedRows} rows returned)`,
	);
	console.log(
		`SECONDARY search_ms=${(searchMs / iterations).toFixed(3)} tags_ms=${(tagsMs / iterations).toFixed(3)}`,
	);
}

if (import.meta.main) {
	main();
}
