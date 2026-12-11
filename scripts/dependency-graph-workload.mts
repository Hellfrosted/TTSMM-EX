// Representative workload for autoresearch (segment 3): SessionMods hydration
// (dependency graph setup) over synthetic mods, the path run at startup and on
// every mod metadata update via hydrateSessionMods.
//
// Usage: node --import=./scripts/fast-anything-register.mjs ./scripts/dependency-graph-workload.mts
// Env: FA_GRAPH_MODS (default 2000), FA_GRAPH_SECONDS (default 6)

import { hydrateSessionMods, SessionMods } from '../src/model/SessionMods';
import { ModType, type ModData, type ModDataOverride } from '../src/model/Mod';
import { buildSteamDependencies, buildWorkshopIds, createPick, runTimedLoop, seededRandom } from './workload-shared';

const NAME_PARTS = [
	'Laser Blaster',
	'Battery',
	'Turret',
	'Wheel',
	'Shield',
	'Rocket Launcher',
	'Refinery',
	'Fabricator',
	'Antenna',
	'Speeder Wing',
	'Drill',
	'Acid Spray',
	'Hawkeye Cannon',
	'Propeller',
	'GPS Module',
	'Link Beam'
];
const PREFIXES = ['GSO', 'Venture', 'Hawke', 'Better Future', 'GeoCorp', 'Reticule', ''];
const DEP_NAME_VARIANTS = ['NuterraSteam', 'nuterrasteambeta', 'Nuterra Steam!', 'Some Other Mod'];

function buildSession(modCount: number): { session: SessionMods; overrides: Map<string, ModDataOverride> } {
	const rand = seededRandom(0xfa57);
	const pick = createPick(rand);
	const now = Date.now();

	// Unique workshop id per mod (as in reality); dependencies sample from
	// these ids plus the external NuterraSteam beta id.
	const workshopIds = buildWorkshopIds(modCount);
	const dependencyIds: bigint[] = [...workshopIds, BigInt(2790966966)];

	// fallow-ignore-next-line complexity -- synthetic mod generator; branching mirrors ModData field-shape coverage
	const mods: ModData[] = Array.from({ length: modCount }, (_, index) => {
		const workshopID = workshopIds[index];
		const isWorkshop = rand() < 0.75;
		const { steamDependencies, steamDependencyNames } = buildSteamDependencies(rand, pick, dependencyIds, 0.8, () =>
			rand() < 0.08 ? pick(DEP_NAME_VARIANTS) : `${pick(PREFIXES)} ${pick(NAME_PARTS)}`
		);
		const snapshotRoll = rand();
		const name = `${pick(PREFIXES)} ${pick(NAME_PARTS)} ${index}`;
		return {
			uid: isWorkshop ? `workshop:${workshopID}` : `local:${index}`,
			id: rand() < 0.8 ? name.replace(/\s+/g, '') : null,
			type: isWorkshop ? ModType.WORKSHOP : rand() < 0.8 ? ModType.LOCAL : ModType.TTQMM,
			name,
			workshopID: isWorkshop ? workshopID : undefined,
			authors: ['Someone'],
			tags: ['GSO'],
			steamDependencies: snapshotRoll < 0.85 ? steamDependencies : undefined,
			steamDependencyNames: snapshotRoll < 0.85 ? steamDependencyNames : undefined,
			steamDependenciesFetchedAt: snapshotRoll < 0.7 ? now - 1000 : snapshotRoll < 0.85 ? now - 48 * 60 * 60 * 1000 : undefined,
			explicitIDDependencies: rand() < 0.3 ? [`${pick(NAME_PARTS).replace(/\s+/g, '')}42`] : undefined
		};
	});

	const overrides = new Map<string, ModDataOverride>();
	for (let i = 0; i < modCount; i += 50) {
		overrides.set(mods[i].uid, { tags: ['Custom'] });
	}

	return { session: new SessionMods(undefined, mods), overrides };
}

function main() {
	const modCount = Number(process.env.FA_GRAPH_MODS ?? 2000);
	const durationMs = Number(process.env.FA_GRAPH_SECONDS ?? 6) * 1000;
	const { session, overrides } = buildSession(modCount);

	let checksum = 0;
	const { elapsedSeconds, iterations } = runTimedLoop(durationMs, () => {
		hydrateSessionMods(session, overrides);
		checksum += session.dependencyGraph.descriptorByKey.size;
	});

	console.log(
		`dependency-graph-workload: ${iterations} hydrations over ${modCount} mods in ${elapsedSeconds.toFixed(2)}s (checksum ${checksum})`
	);
}

if (import.meta.main) {
	main();
}
