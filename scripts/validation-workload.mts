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
import { ModErrorType } from '../src/model/CollectionValidation';
import { ModType, type ModData } from '../src/model/Mod';
import type { ModCollection } from '../src/model/ModCollection';
import { createDefaultAppConfig } from '../src/shared/app-config-defaults';
import { buildSteamDependencies, buildWorkshopIds, createPick, runTimedLoop, seededRandom } from './workload-shared';

const PARTS = ['Laser Blaster', 'Battery', 'Turret', 'Wheel', 'Shield', 'Rocket', 'Antenna', 'Drill'];

function buildWorkload(modCount: number): { session: SessionMods; collection: ModCollection; config: AppConfig } {
	const rand = seededRandom(0xfa57);
	const pick = createPick(rand);
	const now = Date.now();
	// Unique workshop id per mod (as in reality); dependencies sample from them.
	const workshopIds = buildWorkshopIds(modCount);

	const mods: ModData[] = Array.from({ length: modCount }, (_, index) => {
		const workshopID = workshopIds[index];
		const { steamDependencies, steamDependencyNames } = buildSteamDependencies(rand, pick, workshopIds, 1, () => pick(PARTS));
		return {
			uid: `workshop:${workshopID}`,
			id: `${pick(PARTS).replace(/\s+/g, '')}${index}`,
			type: ModType.WORKSHOP,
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
		};
	});

	const session = new SessionMods(undefined, mods);
	hydrateSessionMods(session, new Map());
	const collection: ModCollection = { name: 'All', mods: mods.map((m) => m.uid) };

	const ignored = new Map<ModErrorType, Record<string, string[]>>();
	const ignoredErrorTypes = [ModErrorType.INVALID_ID, ModErrorType.MISSING_DEPENDENCIES, ModErrorType.INCOMPATIBLE_MODS];
	for (const errorType of ignoredErrorTypes) {
		const byUid: Record<string, string[]> = {};
		for (let i = 0; i < 300; i += 1) byUid[`workshop:${2500000000 + i * 7}`] = [`dep-${i}`, `dep-${i + 1}`];
		ignored.set(errorType, byUid);
	}
	const userOverrides = new Map<string, { id: string; tags: string[] }>();
	for (let i = 0; i < 500; i += 1) userOverrides.set(`workshop:${2500000000 + i}`, { id: `id-${i}`, tags: [`t${i}`] });

	const config: AppConfig = {
		...createDefaultAppConfig('win32'),
		workshopID: BigInt(322170),
		localDir: 'C:/games/TT',
		treatNuterraSteamBetaAsEquivalent: true,
		ignoredValidationErrors: ignored,
		userOverrides
	};

	return { session, collection, config };
}

function main() {
	const modCount = Number(process.env.FA_VALIDATION_MODS ?? 2000);
	const durationMs = Number(process.env.FA_VALIDATION_SECONDS ?? 6) * 1000;
	const { session, collection, config } = buildWorkload(modCount);

	const firstErrors = Effect.runSync(validateCollection(session, collection));
	const firstKey = getCollectionValidationKey(collection, config);

	let validateMs = 0;
	let keyMs = 0;
	const { elapsedSeconds, iterations } = runTimedLoop(durationMs, () => {
		const validateStartedAt = performance.now();
		Effect.runSync(validateCollection(session, collection));
		validateMs += performance.now() - validateStartedAt;

		const keyStartedAt = performance.now();
		getCollectionValidationKey(collection, config);
		keyMs += performance.now() - keyStartedAt;
	});

	console.log(`validation-workload: ${iterations} validations over ${modCount} mods in ${elapsedSeconds.toFixed(2)}s`);
	console.log(
		`SECONDARY validate_ms=${(validateMs / iterations).toFixed(3)} key_ms=${(keyMs / iterations).toFixed(3)} errors=${Object.keys(firstErrors).length} key_length=${firstKey.length}`
	);
}

if (import.meta.main) {
	main();
}
