// Representative workload for autoresearch (segment 5): the collection
// validation path — validateCollection over a hydrated 2,000-mod session plus
// getCollectionValidationKey with heavy config maps, as run on collection
// open/edit transitions.
//
// Usage: node --import=./scripts/fast-anything-register.mjs ./scripts/validation-workload.mts
// Env: FA_VALIDATION_MODS (default 2000), FA_VALIDATION_SECONDS (default 6)

import { Effect } from 'effect';
import { hydrateSessionMods, SessionMods } from '../src/model/SessionMods';
import { validateCollection } from '../src/model/collection-validator';
import { getCollectionValidationKey } from '../src/model/collection-validation-result';
import type { AppConfig } from '../src/model/AppConfig';
import type { ModData } from '../src/model/Mod';
import type { ModCollection } from '../src/model/ModCollection';

function mulberry32(seed: number) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 1);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const PARTS = ['Laser Blaster', 'Battery', 'Turret', 'Wheel', 'Shield', 'Rocket', 'Antenna', 'Drill'];

function buildWorkload(modCount: number): { session: SessionMods; collection: ModCollection; config: AppConfig } {
	const rand = mulberry32(0xfa57);
	const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)];
	const now = Date.now();
	const workshopIds: bigint[] = Array.from({ length: 400 }, (_, i) => BigInt(2_600_000_000 + i * 7919));

	const mods: ModData[] = Array.from({ length: modCount }, (_, index) => {
		const workshopID = workshopIds[index % workshopIds.length];
		const depCount = Math.floor(rand() * 7);
		const steamDependencies: bigint[] = [];
		const steamDependencyNames: Record<string, string> = {};
		for (let d = 0; d < depCount; d += 1) {
			const depId = pick(workshopIds);
			steamDependencies.push(depId);
			steamDependencyNames[depId.toString()] = pick(PARTS);
		}
		return {
			uid: `workshop:${workshopID}:${index}`,
			id: `${pick(PARTS).replace(/\s+/g, '')}${index}`,
			type: 'workshop',
			name: `${pick(PARTS)} ${index}`,
			workshopID,
			subscribed: rand() < 0.9,
			installed: rand() < 0.9,
			needsUpdate: rand() < 0.1,
			steamDependencies,
			steamDependencyNames,
			steamDependenciesFetchedAt: now - 1000,
			authors: ['Someone'],
			tags: []
		} as ModData;
	});

	const session = new SessionMods(undefined, mods);
	hydrateSessionMods(session, new Map());
	const collection = { name: 'All', mods: mods.map((m) => m.uid) } as unknown as ModCollection;

	const ignored = new Map<number, Record<string, string[]>>();
	for (let t = 0; t < 3; t += 1) {
		const byUid: Record<string, string[]> = {};
		for (let i = 0; i < 300; i += 1) byUid[`workshop:${2500000000 + i * 7}`] = [`dep-${i}`, `dep-${i + 1}`];
		ignored.set(t, byUid);
	}
	const userOverrides = new Map<string, { id: string; tags: string[] }>();
	for (let i = 0; i < 500; i += 1) userOverrides.set(`workshop:${2500000000 + i}`, { id: `id-${i}`, tags: [`t${i}`] });

	const config = {
		workshopID: BigInt(322170),
		localDir: 'C:/games/TT',
		treatNuterraSteamBetaAsEquivalent: true,
		ignoredValidationErrors: ignored,
		userOverrides
	} as unknown as AppConfig;

	return { session, collection, config };
}

function main() {
	const modCount = Number(process.env.FA_VALIDATION_MODS ?? 2000);
	const durationMs = Number(process.env.FA_VALIDATION_SECONDS ?? 6) * 1000;
	const { session, collection, config } = buildWorkload(modCount);

	const firstErrors = Effect.runSync(validateCollection(session, collection));
	const firstKey = getCollectionValidationKey(collection, config);

	const startedAt = performance.now();
	let iterations = 0;
	let validateMs = 0;
	let keyMs = 0;
	while (performance.now() - startedAt < durationMs) {
		const validateStartedAt = performance.now();
		Effect.runSync(validateCollection(session, collection));
		validateMs += performance.now() - validateStartedAt;

		const keyStartedAt = performance.now();
		getCollectionValidationKey(collection, config);
		keyMs += performance.now() - keyStartedAt;

		iterations += 1;
	}

	const elapsedSeconds = (performance.now() - startedAt) / 1000;
	console.log(
		`validation-workload: ${iterations} validations over ${modCount} mods in ${elapsedSeconds.toFixed(2)}s`
	);
	console.log(
		`SECONDARY validate_ms=${(validateMs / iterations).toFixed(3)} key_ms=${(keyMs / iterations).toFixed(3)} errors=${Object.keys(firstErrors).length} key_length=${firstKey.length}`
	);
}

if (import.meta.main) {
	main();
}
