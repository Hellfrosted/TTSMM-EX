import fs from 'node:fs';
import path from 'node:path';
import { Duration, Effect } from 'effect';
import { app } from 'electron';
import log from 'electron-log';
import { WORKSHOP_ACF_PATH_ENV } from 'shared/user-data';
import type { ModData } from '../model';
import { createWorkshopPlaceholderMod } from '../model';
import { SteamPersonaCache } from './steam-persona-cache';
import Steamworks, { type SteamUGCDetails, type UGCItemVisibility, UGCItemState } from './steamworks';
import { type MainStorageError, writeUtf8FileAtomicEffect } from './storage';
import { getDefaultAppDataDir, resolveUserDataPath } from './user-data';
import { WorkshopMetadataLookupFailure } from './workshop-errors';
import workshopSnapshotData from './workshop-snapshot.json';

const MAX_MODS_PER_PAGE = 50;

export function chunkWorkshopIds(workshopIDs: bigint[]): bigint[][] {
	return Array.from({ length: Math.ceil(workshopIDs.length / MAX_MODS_PER_PAGE) }, (_, i) =>
		workshopIDs.slice(i * MAX_MODS_PER_PAGE, i * MAX_MODS_PER_PAGE + MAX_MODS_PER_PAGE)
	);
}

const WORKSHOP_DETAILS_TIMEOUT = Duration.seconds(30);

interface WorkshopSnapshotEntry {
	authorName: string | null;
	children: string[];
	description: string;
	fileSize: number;
	manifest: string | null;
	previewURL: string;
	result: number;
	steamIDOwner: string;
	tagsDisplayNames: string[];
	timeAddedToUserList: number;
	timeCreated: number;
	timeUpdated: number;
	title: string;
	visibility: UGCItemVisibility;
	workshopID: string;
}

type SteamUGCDetailsWithSnapshotAuthor = SteamUGCDetails & {
	readonly authorName?: string | null;
};

export interface WorkshopMetadataCacheEntry extends WorkshopSnapshotEntry {
	fetchedAt: number;
}

const WORKSHOP_METADATA_CACHE_FILENAME = 'workshop-metadata-cache.json';

// Bundled snapshot of TerraTech workshop metadata (see
// scripts/ship-workshop-data.ts). The scene is stable, so known items are
// served from here or from the persistent local cache; only missing or
// locally-stale ids are fetched from Steam at runtime. Locally fetched
// entries are persisted under the user data dir so they survive relaunch:
// a player who installs everything after a snapshot ships fetches each item
// once, then never again until Steam itself flags it stale.
const workshopSnapshotGeneratedAtMs = Date.parse(workshopSnapshotData.generatedAt);
const workshopSnapshotById = new Map<string, WorkshopMetadataCacheEntry>(
	// oxlint-disable-next-line typescript/no-unsafe-enum-assignment -- the bundled JSON snapshot stores visibility as a plain number; WorkshopSnapshotEntry types it as UGCItemVisibility.
	(workshopSnapshotData.items as WorkshopSnapshotEntry[]).map((entry) => [
		entry.workshopID,
		{ ...entry, fetchedAt: workshopSnapshotGeneratedAtMs }
	])
);

let workshopMetadataCache: { cachePath: string; entries: Map<string, WorkshopMetadataCacheEntry> } | undefined;

function getWorkshopMetadataCachePath(): string {
	const appDataDir = app?.getPath('appData') ?? getDefaultAppDataDir();
	return path.join(resolveUserDataPath({ getPath: () => appDataDir }, process.env), WORKSHOP_METADATA_CACHE_FILENAME);
}

function readWorkshopMetadataCacheEntries(cachePath: string): Map<string, WorkshopMetadataCacheEntry> {
	try {
		const raw = fs.readFileSync(cachePath, 'utf8');
		const parsed: unknown = JSON.parse(raw);
		const entries = parsed && typeof parsed === 'object' ? Reflect.get(parsed, 'entries') : undefined;
		// Drop poisoned entries: a non-numeric workshopID later throws in
		// BigInt() sorts on the persist path.
		return new Map(
			(Array.isArray(entries) ? entries : [])
				.filter(
					(entry): entry is WorkshopMetadataCacheEntry =>
						typeof entry === 'object' &&
						entry !== null &&
						'workshopID' in entry &&
						typeof entry.workshopID === 'string' &&
						/^\d+$/.test(entry.workshopID)
				)
				.map((entry) => [entry.workshopID, entry])
		);
	} catch {
		return new Map();
	}
}

function loadWorkshopMetadataCache(): Map<string, WorkshopMetadataCacheEntry> {
	const cachePath = getWorkshopMetadataCachePath();
	if (workshopMetadataCache?.cachePath !== cachePath) {
		workshopMetadataCache = {
			cachePath,
			entries: readWorkshopMetadataCacheEntries(cachePath)
		};
	}
	return workshopMetadataCache.entries;
}

function toWorkshopMetadataCacheEntry(
	detail: SteamUGCDetails,
	authorName: string | null,
	fetchedAt: number,
	manifest: string | null
): WorkshopMetadataCacheEntry {
	return {
		authorName,
		children: (detail.children ?? []).map((childId) => childId.toString()),
		description: detail.description ?? '',
		fetchedAt,
		fileSize: detail.fileSize ?? 0,
		manifest,
		previewURL: detail.previewURL ?? '',
		result: detail.result,
		steamIDOwner: detail.steamIDOwner ?? '0',
		tagsDisplayNames: detail.tagsDisplayNames ?? [],
		timeAddedToUserList: detail.timeAddedToUserList ?? 0,
		timeCreated: detail.timeCreated ?? 0,
		timeUpdated: detail.timeUpdated ?? 0,
		title: detail.title ?? '',
		visibility: detail.visibility ?? 0,
		workshopID: detail.publishedFileId.toString()
	};
}

function resolveFetchedManifest(
	workshopID: string,
	manifests: Map<string, string>,
	previousEntry: WorkshopMetadataCacheEntry | undefined
): string | null {
	return manifests.get(workshopID) ?? previousEntry?.manifest ?? null;
}

function writeWorkshopMetadataCache(cache: Map<string, WorkshopMetadataCacheEntry>) {
	return writeUtf8FileAtomicEffect(
		getWorkshopMetadataCachePath(),
		JSON.stringify({
			version: 1,
			entries: [...cache.values()].toSorted((left, right) => (BigInt(left.workshopID) < BigInt(right.workshopID) ? -1 : 1))
		})
	);
}

// The inventory scan keeps its historical swallow-and-warn behavior.
const persistWorkshopMetadataCache = (cache: Map<string, WorkshopMetadataCacheEntry>) =>
	writeWorkshopMetadataCache(cache).pipe(
		Effect.catch((error) => Effect.sync(() => log.warn('Failed to persist workshop metadata cache', error)))
	);

// The catalogue upsert fails instead, so a lost write is reported rather than
// silently reverting to stale metadata on the next launch.
const persistWorkshopMetadataCacheStrict = (cache: Map<string, WorkshopMetadataCacheEntry>) => writeWorkshopMetadataCache(cache);

export function getWorkshopSnapshotGeneratedAt(): string {
	return workshopSnapshotData.generatedAt;
}

/**
 * Every catalogue entry this app knows about: the bundled snapshot unioned
 * with the persistent local metadata cache, freshest copy per Workshop id.
 * The catalogue is scoped to Mods-tagged Workshop items (like the snapshot),
 * so cache-only entries without the Mods tag are excluded.
 */
export function getWorkshopCatalogueEntries(): WorkshopMetadataCacheEntry[] {
	const localCache = loadWorkshopMetadataCache();
	const ids = new Set<string>([...workshopSnapshotById.keys(), ...localCache.keys()]);
	return [...ids]
		.flatMap((workshopID) => {
			const entry = getFreshestWorkshopEntry(workshopID, localCache);
			if (!entry) {
				return [];
			}
			return workshopSnapshotById.has(workshopID) || hasWorkshopModTag(entry.tagsDisplayNames) ? [entry] : [];
		})
		.toSorted((left, right) => (BigInt(left.workshopID) < BigInt(right.workshopID) ? -1 : 1));
}

/**
 * Persists the in-memory metadata cache strictly, for explicit catalogue
 * refreshes that must not report success when the write was lost. The
 * inventory scan path keeps the swallow-and-warn persist.
 */
export const flushWorkshopCatalogueCache = Effect.fnUntraced(function* (): Effect.fn.Return<void, MainStorageError> {
	const cache = yield* Effect.sync(loadWorkshopMetadataCache);
	if (cache.size > 0) {
		yield* persistWorkshopMetadataCacheStrict(cache);
	}
});

export const upsertWorkshopCatalogueEntries = Effect.fnUntraced(function* (
	entries: readonly WorkshopMetadataCacheEntry[]
): Effect.fn.Return<void, MainStorageError> {
	if (entries.length === 0) {
		return;
	}
	const localCache = yield* Effect.sync(loadWorkshopMetadataCache);
	let changed = false;
	for (const entry of entries) {
		const existing = getFreshestWorkshopEntry(entry.workshopID, localCache);
		if (!existing || entry.fetchedAt >= existing.fetchedAt) {
			localCache.set(entry.workshopID, entry);
			changed = true;
		}
	}
	if (changed) {
		yield* persistWorkshopMetadataCacheStrict(localCache);
	}
});

function getFreshestWorkshopEntry(
	workshopID: string,
	localCache: Map<string, WorkshopMetadataCacheEntry>
): WorkshopMetadataCacheEntry | undefined {
	const snapshotEntry = workshopSnapshotById.get(workshopID);
	const cachedEntry = localCache.get(workshopID);
	if (!cachedEntry || (snapshotEntry && snapshotEntry.fetchedAt > cachedEntry.fetchedAt)) {
		return snapshotEntry;
	}
	return cachedEntry;
}

let workshopManifestsMemo: { acfPath: string; mtimeMs: number | undefined; manifests: Map<string, string> } | undefined;

function getWorkshopAcfPath(): string | undefined {
	const overridePath = process.env[WORKSHOP_ACF_PATH_ENV];
	if (overridePath) {
		return overridePath;
	}
	try {
		const installDir = Steamworks.getAppInstallDir(285920);
		return installDir ? path.join(installDir, '..', '..', 'workshop', 'appworkshop_285920.acf') : undefined;
	} catch {
		return undefined;
	}
}

function readWorkshopManifests(acfPath: string): Map<string, string> {
	const manifests = new Map<string, string>();
	try {
		const acfText = fs.readFileSync(acfPath, 'utf8');
		for (const match of acfText.matchAll(/"(\d{6,})"\s*\{([^}]*)\}/g)) {
			const manifest = match[2].match(/"manifest"\s*"(\d+)"/)?.[1];
			if (manifest) {
				manifests.set(match[1], manifest);
			}
		}
	} catch {
		return new Map();
	}
	return manifests;
}

function loadWorkshopManifests(): Map<string, string> {
	const acfPath = getWorkshopAcfPath();
	if (!acfPath) {
		return new Map();
	}
	let mtimeMs: number | undefined;
	try {
		mtimeMs = fs.statSync(acfPath).mtimeMs;
	} catch {
		mtimeMs = undefined;
	}
	// Keyed by path + mtime so Steam updating the acf invalidates the memo;
	// a failed stat falls back to path-only matching.
	if (workshopManifestsMemo?.acfPath !== acfPath || workshopManifestsMemo.mtimeMs !== mtimeMs) {
		workshopManifestsMemo = {
			acfPath,
			mtimeMs,
			manifests: readWorkshopManifests(acfPath)
		};
	}
	return workshopManifestsMemo.manifests;
}

function getManifestStaleness(entry: WorkshopMetadataCacheEntry, manifests: Map<string, string>): boolean | undefined {
	const acfManifest = manifests.get(entry.workshopID);
	if (!entry.manifest || !acfManifest) {
		return undefined;
	}
	return acfManifest !== entry.manifest;
}

function hasLocalUpdateSignal(entry: WorkshopMetadataCacheEntry): boolean {
	const state = Steamworks.ugcGetItemState(BigInt(entry.workshopID));
	if ((state & UGCItemState.NeedsUpdate) !== 0) {
		return true;
	}
	const installInfo = Steamworks.ugcGetItemInstallInfo(BigInt(entry.workshopID));
	// installInfo.timestamp is the local download wall-clock time, so compare
	// it against when the entry was captured — not the item's own last-edit
	// time (a download always happens after the edit it installs).
	return installInfo !== undefined && installInfo.timestamp * 1000 > entry.fetchedAt;
}

// Staleness is answered locally, without fetching. A local update signal
// (NeedsUpdate bit, install timestamp vs capture time) wins first: the item
// changed on disk after capture, so the entry is stale regardless of any
// manifest. Otherwise, when both the entry and the local appworkshop acf
// carry a content manifest, equality is exact version identity. Only
// flagged entries refetch.
function isWorkshopEntryStale(entry: WorkshopMetadataCacheEntry, manifests: Map<string, string>): boolean {
	let hasLocalSignal = false;
	try {
		hasLocalSignal = hasLocalUpdateSignal(entry);
	} catch {
		hasLocalSignal = false;
	}
	if (hasLocalSignal) {
		return true;
	}
	return getManifestStaleness(entry, manifests) ?? false;
}

function materializeWorkshopEntry(entry: WorkshopMetadataCacheEntry): SteamUGCDetailsWithSnapshotAuthor {
	return {
		acceptForUse: true,
		authorName: entry.authorName,
		banned: false,
		children: entry.children.map((childId) => BigInt(childId)),
		consumerAppID: 285920,
		creatorAppID: 285920,
		description: entry.description,
		file: '',
		fileName: '',
		fileSize: entry.fileSize,
		fileType: 0,
		metadata: '',
		previewFile: '',
		previewFileSize: 0,
		previewURL: entry.previewURL,
		publishedFileId: BigInt(entry.workshopID),
		// oxlint-disable-next-line typescript/no-unsafe-enum-assignment -- entry.result is the persisted numeric Steam result code from the cache/snapshot JSON; SteamUGCDetails types it as EResult.
		result: entry.result,
		score: 0,
		steamIDOwner: entry.steamIDOwner,
		tags: entry.tagsDisplayNames,
		tagsDisplayNames: entry.tagsDisplayNames,
		tagsTruncated: false,
		timeAddedToUserList: entry.timeAddedToUserList,
		timeCreated: entry.timeCreated,
		timeUpdated: entry.timeUpdated,
		title: entry.title,
		URL: '',
		visibility: entry.visibility,
		votesDown: 0,
		votesUp: 0
	};
}

const fetchRawWorkshopDetailsForList = Effect.fnUntraced(function* (
	workshopIDs: bigint[]
): Effect.fn.Return<SteamUGCDetails[], WorkshopMetadataLookupFailure> {
	return yield* Effect.tryPromise({
		try: () =>
			new Promise<SteamUGCDetails[]>((resolve, reject) => {
				Steamworks.getUGCDetails(
					workshopIDs.map((workshopID) => workshopID.toString()),
					(steamDetails: SteamUGCDetails[]) => {
						log.silly(
							`Raw workshop list results: ${JSON.stringify(steamDetails, (_, value) => (typeof value === 'bigint' ? value.toString() : value), 2)}`
						);
						resolve(steamDetails);
					},
					(err: Error) => {
						log.error(`Failed to fetch mod details for workshop mods ${workshopIDs.join(',')}`);
						log.error(err);
						reject(err);
					}
				);
			}),
		catch: (error) => new WorkshopMetadataLookupFailure(workshopIDs, error)
	}).pipe(
		Effect.timeoutOrElse({
			duration: WORKSHOP_DETAILS_TIMEOUT,
			orElse: () =>
				Effect.fail(new WorkshopMetadataLookupFailure(workshopIDs, new Error('Steam Workshop metadata lookup timed out after 30 seconds')))
		})
	);
});

export const getRawWorkshopDetailsForList = Effect.fnUntraced(function* (
	workshopIDs: bigint[],
	options: { persistCache?: boolean; onFetchedDetails?: () => void } = {}
): Effect.fn.Return<SteamUGCDetails[], WorkshopMetadataLookupFailure> {
	const localCache = yield* Effect.sync(loadWorkshopMetadataCache);
	const workshopManifests = loadWorkshopManifests();
	const missingWorkshopIDs = workshopIDs.filter((workshopID) => {
		const entry = getFreshestWorkshopEntry(workshopID.toString(), localCache);
		return !entry || isWorkshopEntryStale(entry, workshopManifests);
	});
	const fetchedDetails = missingWorkshopIDs.length > 0 ? yield* fetchRawWorkshopDetailsForList(missingWorkshopIDs) : [];
	if (fetchedDetails.length > 0) {
		const fetchedAt = Date.now();
		for (const detail of fetchedDetails) {
			const workshopID = detail.publishedFileId.toString();
			const previousEntry = getFreshestWorkshopEntry(workshopID, localCache);
			localCache.set(
				workshopID,
				toWorkshopMetadataCacheEntry(
					detail,
					previousEntry?.authorName ?? null,
					fetchedAt,
					resolveFetchedManifest(workshopID, workshopManifests, previousEntry)
				)
			);
		}
		options.onFetchedDetails?.();
		// Callers fetching many chunks defer the write and persist once.
		if (options.persistCache !== false) {
			yield* persistWorkshopMetadataCache(localCache);
		}
	}
	const fetchedById = new Map(fetchedDetails.map((detail) => [detail.publishedFileId.toString(), detail]));
	return workshopIDs.flatMap((workshopID) => {
		const fetched = fetchedById.get(workshopID.toString());
		if (fetched) {
			return [fetched];
		}
		const entry = getFreshestWorkshopEntry(workshopID.toString(), localCache);
		const materialized = entry ? materializeWorkshopEntry(entry) : undefined;
		return materialized ? [materialized] : [];
	});
});

export function createWorkshopPotentialMod(workshopID: bigint): ModData {
	return {
		...createWorkshopPlaceholderMod(workshopID),
		path: ''
	};
}

export function hasWorkshopModTag(tags: string[] | undefined): boolean {
	return !!tags?.some((tag) => tag.toLowerCase() === 'mods');
}

export const populateWorkshopModMetadata = Effect.fnUntraced(function* (
	potentialMod: ModData,
	steamUGCDetails?: SteamUGCDetailsWithSnapshotAuthor
): Effect.fn.Return<void, unknown, SteamPersonaCache> {
	if (!steamUGCDetails) {
		return;
	}

	potentialMod.description = steamUGCDetails.description;
	potentialMod.name = steamUGCDetails.title;
	potentialMod.tags = steamUGCDetails.tagsDisplayNames;
	potentialMod.size = steamUGCDetails.fileSize;
	potentialMod.dateAdded = new Date(steamUGCDetails.timeAddedToUserList * 1000);
	potentialMod.dateCreated = new Date(steamUGCDetails.timeCreated * 1000);
	potentialMod.lastWorkshopUpdate = new Date(steamUGCDetails.timeUpdated * 1000);
	potentialMod.preview = steamUGCDetails.previewURL;

	const snapshotAuthor = steamUGCDetails.authorName;
	// A snapshot/cache entry can carry the raw owner id as its author name
	// when Steam returned no persona; never surface that as an author.
	const usableSnapshotAuthor = snapshotAuthor && snapshotAuthor !== steamUGCDetails.steamIDOwner ? snapshotAuthor : undefined;
	const author = usableSnapshotAuthor ?? (yield* (yield* SteamPersonaCache).resolve(steamUGCDetails.steamIDOwner));
	if (author !== undefined) {
		potentialMod.authors = [author];
	}
});

export const getWorkshopDetailsMap = Effect.fnUntraced(function* (
	workshopIDs: Iterable<bigint>
): Effect.fn.Return<Map<bigint, SteamUGCDetails>> {
	const workshopDetailMap = new Map<bigint, SteamUGCDetails>();
	let fetchedAnyDetails = false;

	for (const workshopChunk of chunkWorkshopIds([...workshopIDs])) {
		if (workshopChunk.length === 0) {
			continue;
		}

		const workshopDetails = yield* getRawWorkshopDetailsForList(workshopChunk, {
			onFetchedDetails: () => {
				fetchedAnyDetails = true;
			},
			persistCache: false
		}).pipe(
			Effect.catch((error) => {
				log.warn(
					`Failed to enrich workshop metadata for chunk ${JSON.stringify(workshopChunk, (_, value) => (typeof value === 'bigint' ? value.toString() : value))}`
				);
				log.warn(error);
				return Effect.succeed<SteamUGCDetails[]>([]);
			})
		);
		workshopDetails.forEach((detail) => {
			workshopDetailMap.set(detail.publishedFileId, detail);
		});
	}

	if (fetchedAnyDetails) {
		// One persist for the whole loop instead of one per chunk; the
		// shared in-memory cache Map is already mutated per chunk.
		yield* persistWorkshopMetadataCache(loadWorkshopMetadataCache());
	}

	return workshopDetailMap;
});
