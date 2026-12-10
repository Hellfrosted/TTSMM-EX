// Representative workload for autoresearch (segment 3): SessionMods hydration
// (dependency graph setup) over synthetic mods, the path run at startup and on
// every mod metadata update via hydrateSessionMods.
//
// Usage: node --import=./scripts/fast-anything-register.mjs ./scripts/dependency-graph-workload.mts
// Env: FA_GRAPH_MODS (default 2000), FA_GRAPH_SECONDS (default 6)

import { hydrateSessionMods, SessionMods } from '../src/model/SessionMods';
import type { ModData, ModDataOverride, ModType } from '../src/model/Mod';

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
	const rand = mulberry32(0xfa57);
	const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)];
	const now = Date.now();

	const workshopIds: bigint[] = Array.from({ length: 400 }, (_, i) => BigInt(2_600_000_000 + i * 7919));
	workshopIds.push(BigInt(2790966966)); // NuterraSteam beta workshop id

	const mods: ModData[] = Array.from({ length: modCount }, (_, index) => {
		const workshopID = workshopIds[index % workshopIds.length];
		const isWorkshop = rand() < 0.75;
		const depCount = Math.floor(rand() * 7);
		const steamDependencies: bigint[] = [];
		const steamDependencyNames: Record<string, string> = {};
		for (let d = 0; d < depCount; d += 1) {
			const depId = pick(workshopIds);
			steamDependencies.push(depId);
			if (rand() < 0.8) {
				steamDependencyNames[depId.toString()] = rand() < 0.08 ? pick(DEP_NAME_VARIANTS) : `${pick(PREFIXES)} ${pick(NAME_PARTS)}`;
			}
		}
		const snapshotRoll = rand();
		const name = `${pick(PREFIXES)} ${pick(NAME_PARTS)} ${index}`;
		return {
			uid: isWorkshop ? `workshop:${workshopID}:${index}` : `local:${index}`,
			id: rand() < 0.8 ? name.replace(/\s+/g, '') : null,
			type: (isWorkshop ? 'workshop' : rand() < 0.8 ? 'local' : 'ttqmm') as ModType,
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

	const startedAt = performance.now();
	let iterations = 0;
	let checksum = 0;
	while (performance.now() - startedAt < durationMs) {
		hydrateSessionMods(session, overrides);
		checksum += session.dependencyGraph.descriptorByKey.size;
		iterations += 1;
	}

	const elapsedSeconds = (performance.now() - startedAt) / 1000;
	console.log(
		`dependency-graph-workload: ${iterations} hydrations over ${modCount} mods in ${elapsedSeconds.toFixed(2)}s (checksum ${checksum})`
	);
}

if (import.meta.main) {
	main();
}
