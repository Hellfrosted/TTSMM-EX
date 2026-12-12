import { Duration, Effect, Result } from 'effect';
import log from 'electron-log';
import { TERRATECH_STEAM_APP_ID } from 'shared/terratech';
import type { ModsBrowserCatalogue, ModsBrowserItem, ModsBrowserRefreshRequest, ModsBrowserRefreshResult } from 'shared/mods-browser';
import {
	createWorkshopPotentialMod,
	flushWorkshopCatalogueCache,
	getRawWorkshopDetailsForList,
	getWorkshopCatalogueEntries,
	getWorkshopSnapshotGeneratedAt,
	upsertWorkshopCatalogueEntries,
	type WorkshopMetadataCacheEntry
} from './mod-workshop-metadata';
import Steamworks, { type SteamPageResults, UGCItemVisibility, UGCMatchingType, UGCQueryType } from './steamworks';
import { ModsBrowserRefreshFailure, WorkshopPagingFailure, WorkshopPagingStalled } from './workshop-errors';
import { applyWorkshopRuntimeState } from './workshop-actions';

const TERRATECH_APP_ID = Number(TERRATECH_STEAM_APP_ID);
const CATALOGUE_PAGE_TIMEOUT = Duration.seconds(30);
const CATALOGUE_TOTAL_TIMEOUT = Duration.minutes(3);
const STEAM_WEB_API_PAGE_SIZE = 50;
const STEAM_WEB_API_TIMEOUT_MS = 30_000;
const STEAM_WEB_API_TOTAL_TIMEOUT_MS = 120_000;
const MAX_CATALOGUE_PAGES = 100;

export interface ModsBrowserRuntimeState {
	subscribed: boolean | null;
	installed: boolean | null;
	downloading: boolean | null;
	downloadPending: boolean | null;
	needsUpdate: boolean | null;
}

export interface ModsBrowserCatalogueBuildOptions {
	entries?: readonly WorkshopMetadataCacheEntry[];
	readRuntimeState?: (workshopID: bigint) => ModsBrowserRuntimeState;
	steamworksReady?: boolean;
	fetchedAt?: number;
}

function readRuntimeStateFromSteamworks(workshopID: bigint): ModsBrowserRuntimeState {
	const mod = createWorkshopPotentialMod(workshopID);
	applyWorkshopRuntimeState(mod);
	return {
		downloadPending: mod.downloadPending ?? null,
		downloading: mod.downloading ?? null,
		installed: mod.installed ?? null,
		needsUpdate: mod.needsUpdate ?? null,
		subscribed: mod.subscribed ?? null
	};
}

const UNKNOWN_RUNTIME_STATE: ModsBrowserRuntimeState = {
	downloadPending: null,
	downloading: null,
	installed: null,
	needsUpdate: null,
	subscribed: null
};

/**
 * Builds the browsable catalogue from the bundled snapshot unioned with the
 * persistent local metadata cache, enriched with per-item Steamworks state.
 * Snapshot metadata is exact-versioned by content manifest for installed
 * items; unsubscribed items rely on the snapshot/local cache until a refresh
 * revalidates them (see the refresh programs below).
 */
export function buildModsBrowserCatalogue(options: ModsBrowserCatalogueBuildOptions = {}): ModsBrowserCatalogue {
	const entries = options.entries ?? getWorkshopCatalogueEntries();
	const steamworksReady = options.steamworksReady ?? false;
	const readRuntimeState = options.readRuntimeState ?? readRuntimeStateFromSteamworks;
	const titleById = new Map(entries.map((entry) => [entry.workshopID, entry.title]));

	const items: ModsBrowserItem[] = entries.map((entry) => {
		const runtimeState = steamworksReady ? readRuntimeState(BigInt(entry.workshopID)) : UNKNOWN_RUNTIME_STATE;
		const dependencyNames: Record<string, string> = {};
		for (const dependencyId of entry.children) {
			const dependencyTitle = titleById.get(dependencyId);
			if (dependencyTitle) {
				dependencyNames[dependencyId] = dependencyTitle;
			}
		}
		return {
			authorName: entry.authorName && entry.authorName !== entry.steamIDOwner ? entry.authorName : undefined,
			dependencyIds: [...entry.children],
			dependencyNames,
			description: entry.description,
			downloadPending: runtimeState.downloadPending,
			downloading: runtimeState.downloading,
			fileSize: entry.fileSize,
			installed: runtimeState.installed,
			needsUpdate: runtimeState.needsUpdate,
			previewUrl: entry.previewURL || undefined,
			subscribed: runtimeState.subscribed,
			tags: [...entry.tagsDisplayNames],
			timeCreated: entry.timeCreated,
			timeUpdated: entry.timeUpdated,
			title: entry.title,
			visibility: entry.visibility,
			workshopId: entry.workshopID
		};
	});

	return {
		fetchedAt: options.fetchedAt ?? Date.now(),
		items,
		snapshotGeneratedAt: getWorkshopSnapshotGeneratedAt(),
		steamworksReady,
		warnings: steamworksReady ? [] : ['Steamworks is not ready, so subscription and install state are unknown. Items can still be browsed.']
	};
}

export function getModsBrowserCatalogueProgram(
	steamworksReady: boolean,
	options: ModsBrowserCatalogueBuildOptions = {}
): Effect.Effect<ModsBrowserCatalogue> {
	return Effect.sync(() => buildModsBrowserCatalogue({ ...options, steamworksReady }));
}

const fetchSteamworksCataloguePage = Effect.fnUntraced(function* (
	pageNum: number
): Effect.fn.Return<SteamPageResults, WorkshopPagingFailure | WorkshopPagingStalled> {
	return yield* Effect.tryPromise({
		try: () =>
			new Promise<SteamPageResults>((resolve, reject) => {
				Steamworks.ugcGetItems({
					error_callback: reject,
					options: {
						app_id: TERRATECH_APP_ID,
						page_num: pageNum,
						required_tag: 'Mods'
					},
					success_callback: resolve,
					ugc_matching_type: UGCMatchingType.ItemsReadyToUse,
					ugc_query_type: UGCQueryType.RankedByPublicationDate
				});
			}),
		catch: (error) => new WorkshopPagingFailure(pageNum, error)
	}).pipe(
		Effect.timeoutOrElse({
			duration: CATALOGUE_PAGE_TIMEOUT,
			orElse: () => Effect.fail(new WorkshopPagingStalled(pageNum, 'timeout'))
		})
	);
});

export interface SteamworksCatalogueEnumerationDeps {
	fetchPage?: (pageNum: number) => Effect.Effect<SteamPageResults, WorkshopPagingFailure | WorkshopPagingStalled>;
	fetchDetails?: (workshopIDs: bigint[]) => Effect.Effect<unknown, unknown>;
	flushCatalogueCache?: () => Effect.Effect<void, unknown>;
	maxPages?: number;
}

export const refreshModsBrowserCatalogueFromSteamworks = Effect.fnUntraced(function* (
	deps: SteamworksCatalogueEnumerationDeps = {}
): Effect.fn.Return<{ discoveredCount: number }, ModsBrowserRefreshFailure> {
	const fetchPage = deps.fetchPage ?? fetchSteamworksCataloguePage;
	const fetchDetails = deps.fetchDetails ?? ((ids: bigint[]) => getRawWorkshopDetailsForList(ids));
	const flushCatalogueCache = deps.flushCatalogueCache ?? (() => flushWorkshopCatalogueCache());
	const maxPages = deps.maxPages ?? MAX_CATALOGUE_PAGES;

	const program = Effect.fnUntraced(function* (): Effect.fn.Return<
		{ discoveredCount: number },
		WorkshopPagingFailure | WorkshopPagingStalled | ModsBrowserRefreshFailure
	> {
		const discoveredIds = new Set<bigint>();
		let totalItems = Number.POSITIVE_INFINITY;
		for (let pageNum = 1; pageNum <= maxPages; pageNum += 1) {
			const page = yield* fetchPage(pageNum);
			totalItems = page.totalItems;
			let addedOnPage = 0;
			for (const item of page.items) {
				if (!discoveredIds.has(item.publishedFileId)) {
					discoveredIds.add(item.publishedFileId);
					addedOnPage += 1;
				}
			}
			if (discoveredIds.size >= totalItems) {
				break;
			}
			if (page.items.length === 0) {
				// An empty page before the reported total means discovery is
				// incomplete; reporting the partial set as success would hide
				// the missing items.
				return yield* Effect.fail(new WorkshopPagingStalled(pageNum, 'no-progress'));
			}
			if (addedOnPage === 0) {
				return yield* Effect.fail(new WorkshopPagingStalled(pageNum, 'no-progress'));
			}
			if (pageNum === maxPages) {
				return yield* Effect.fail(new WorkshopPagingStalled(pageNum, 'page-limit'));
			}
		}
		if (discoveredIds.size === 0) {
			return yield* Effect.fail(new WorkshopPagingStalled(1, 'no-progress'));
		}
		// Persists details for ids missing from the snapshot/cache and serves
		// known ids from there; the same path the inventory scan already uses.
		// Detail and persistence failures stay distinct from paging failures.
		yield* fetchDetails([...discoveredIds]).pipe(Effect.mapError((error) => new ModsBrowserRefreshFailure('steamworks', error)));
		yield* flushCatalogueCache().pipe(Effect.mapError((error) => new ModsBrowserRefreshFailure('steamworks', error)));
		return { discoveredCount: discoveredIds.size };
	});

	return yield* program().pipe(
		Effect.timeoutOrElse({
			duration: CATALOGUE_TOTAL_TIMEOUT,
			orElse: () => Effect.fail(new WorkshopPagingStalled(0, 'timeout'))
		}),
		Effect.mapError((error) => (error instanceof ModsBrowserRefreshFailure ? error : new ModsBrowserRefreshFailure('steamworks', error)))
	);
});

function isRecordValue(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

function readStringField(entry: Record<string, unknown>, key: string): string | undefined {
	const value = Reflect.get(entry, key);
	return typeof value === 'string' ? value : undefined;
}

function readNumberField(entry: Record<string, unknown>, key: string): number | undefined {
	const value = Reflect.get(entry, key);
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readTagNames(entry: Record<string, unknown>): string[] | undefined {
	const tags = Reflect.get(entry, 'tags');
	if (!Array.isArray(tags)) {
		return undefined;
	}
	return tags.flatMap((tag) => {
		if (!isRecordValue(tag)) {
			return [];
		}
		const name = Reflect.get(tag, 'tag');
		return typeof name === 'string' && name.length > 0 ? [name] : [];
	});
}

function readVisibilityField(
	entry: Record<string, unknown>,
	fallback: WorkshopMetadataCacheEntry['visibility']
): WorkshopMetadataCacheEntry['visibility'] {
	switch (readNumberField(entry, 'visibility')) {
		case UGCItemVisibility.Public:
			return UGCItemVisibility.Public;
		case UGCItemVisibility.FriendsOnly:
			return UGCItemVisibility.FriendsOnly;
		case UGCItemVisibility.Private:
			return UGCItemVisibility.Private;
		default:
			return fallback;
	}
}

function readFileSizeField(entry: Record<string, unknown>, fallback: number): number {
	const rawFileSize = Reflect.get(entry, 'file_size');
	const fileSize = typeof rawFileSize === 'number' ? rawFileSize : Number.parseInt(readStringField(entry, 'file_size') ?? '', 10);
	return Number.isFinite(fileSize) ? fileSize : fallback;
}

function toRefreshedCatalogueEntry(
	detail: Record<string, unknown>,
	previous: WorkshopMetadataCacheEntry,
	fetchedAt: number
): WorkshopMetadataCacheEntry {
	const tags = readTagNames(detail);
	const refreshedManifest = readStringField(detail, 'hcontent_file');
	// Children are preserved for display because the Web API omits them, but
	// they were verified against the previous manifest — including an empty
	// list, since the new version may have added dependencies. Adopting a
	// changed manifest would make later manifest-equality checks treat those
	// unverified children as current for the new version, so the refreshed
	// entry keeps the previous manifest identity until Steamworks details
	// are fetched for the new version. (An identical manifest adopts as-is.)
	const manifest = refreshedManifest === previous.manifest ? refreshedManifest : previous.manifest;
	return {
		authorName: previous.authorName,
		children: [...previous.children],
		description: readStringField(detail, 'description') ?? previous.description,
		fetchedAt,
		fileSize: readFileSizeField(detail, previous.fileSize),
		manifest,
		previewURL: readStringField(detail, 'preview_url') ?? previous.previewURL,
		result: 1,
		steamIDOwner: readStringField(detail, 'creator') ?? previous.steamIDOwner,
		// A present-but-empty tag list is authoritative (the item was
		// untagged); only a missing/non-array tags field keeps the old tags.
		tagsDisplayNames: tags ?? [...previous.tagsDisplayNames],
		timeAddedToUserList: previous.timeAddedToUserList,
		timeCreated: readNumberField(detail, 'time_created') ?? previous.timeCreated,
		timeUpdated: readNumberField(detail, 'time_updated') ?? previous.timeUpdated,
		title: readStringField(detail, 'title') ?? previous.title,
		visibility: readVisibilityField(detail, previous.visibility),
		workshopID: previous.workshopID
	};
}

function readRefreshableWorkshopId(detail: Record<string, unknown>): string | undefined {
	if (Reflect.get(detail, 'result') !== 1) {
		return undefined;
	}
	const workshopID = readStringField(detail, 'publishedfileid');
	return workshopID && /^\d+$/.test(workshopID) ? workshopID : undefined;
}

/**
 * Maps one keyless GetPublishedFileDetails page onto catalogue entries.
 * The Web API response carries no Workshop children, so each refreshed entry
 * keeps the previous entry's children, author name, and user-list time.
 */
export function parseWorkshopEntriesFromPublishedFileDetails(
	payload: unknown,
	previousById: ReadonlyMap<string, WorkshopMetadataCacheEntry>,
	fetchedAt: number
): WorkshopMetadataCacheEntry[] {
	const response = isRecordValue(payload) ? Reflect.get(payload, 'response') : undefined;
	const details = isRecordValue(response) ? Reflect.get(response, 'publishedfiledetails') : undefined;
	if (!Array.isArray(details)) {
		throw new ModsBrowserRefreshFailure('web-api', new Error('Steam Web API response is missing publishedfiledetails'));
	}

	const entries: WorkshopMetadataCacheEntry[] = [];
	for (const detail of details) {
		if (!isRecordValue(detail)) {
			continue;
		}
		const workshopID = readRefreshableWorkshopId(detail);
		const previous = workshopID ? previousById.get(workshopID) : undefined;
		if (previous) {
			entries.push(toRefreshedCatalogueEntry(detail, previous, fetchedAt));
		}
	}
	return entries;
}

function fetchPublishedFileDetailsPage(ids: string[]): Effect.Effect<unknown, ModsBrowserRefreshFailure> {
	return Effect.tryPromise({
		try: async () => {
			const body = new URLSearchParams({
				appid: TERRATECH_STEAM_APP_ID,
				itemcount: String(ids.length)
			});
			ids.forEach((id, index) => body.set(`publishedfileids[${index}]`, id));
			const response = await fetch('https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/', {
				body,
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				method: 'POST',
				redirect: 'error',
				signal: AbortSignal.timeout(STEAM_WEB_API_TIMEOUT_MS)
			});
			if (!response.ok) {
				throw new Error(`HTTP ${response.status}`);
			}
			return response.json();
		},
		catch: (error) => (error instanceof ModsBrowserRefreshFailure ? error : new ModsBrowserRefreshFailure('web-api', error))
	});
}

export interface WebApiCatalogueRefreshDeps {
	fetchPage?: (ids: string[]) => Effect.Effect<unknown, ModsBrowserRefreshFailure>;
	getEntries?: () => WorkshopMetadataCacheEntry[];
	upsertEntries?: (entries: readonly WorkshopMetadataCacheEntry[]) => Effect.Effect<void, unknown>;
	now?: () => number;
}

function chunkStrings(values: string[], size: number): string[][] {
	const chunks: string[][] = [];
	for (let index = 0; index < values.length; index += size) {
		chunks.push(values.slice(index, index + size));
	}
	return chunks;
}

/**
 * Revalidates every known catalogue id against the keyless Steam Web API and
 * persists refreshed entries to the local metadata cache. This updates
 * titles, sizes, timestamps, previews, and content manifests, but cannot
 * discover items outside the current catalogue: discovery endpoint
 * IPublishedFileService/QueryFiles requires an API key (verified 403
 * keyless), so new-item discovery belongs to the Steamworks refresh.
 */
export const refreshModsBrowserCatalogueFromWebApi = Effect.fnUntraced(function* (
	deps: WebApiCatalogueRefreshDeps = {}
): Effect.fn.Return<number, ModsBrowserRefreshFailure> {
	const fetchPage = deps.fetchPage ?? fetchPublishedFileDetailsPage;
	const getEntries = deps.getEntries ?? getWorkshopCatalogueEntries;
	const upsertEntries = deps.upsertEntries ?? upsertWorkshopCatalogueEntries;
	const entries = yield* Effect.sync(getEntries);
	const previousById = new Map(entries.map((entry) => [entry.workshopID, entry]));
	const now = deps.now ?? Date.now;
	const fetchedAt = now();
	const deadline = fetchedAt + STEAM_WEB_API_TOTAL_TIMEOUT_MS;
	let refreshedCount = 0;

	for (const chunk of chunkStrings(
		entries.map((entry) => entry.workshopID),
		STEAM_WEB_API_PAGE_SIZE
	)) {
		if (now() >= deadline) {
			return yield* Effect.fail(new ModsBrowserRefreshFailure('web-api', new Error('Steam Web API refresh timed out')));
		}
		const payload = yield* fetchPage(chunk);
		const parsed = yield* Effect.try({
			try: () => parseWorkshopEntriesFromPublishedFileDetails(payload, previousById, fetchedAt),
			catch: (error) => (error instanceof ModsBrowserRefreshFailure ? error : new ModsBrowserRefreshFailure('web-api', error))
		});
		yield* upsertEntries(parsed).pipe(
			Effect.mapError((error) => (error instanceof ModsBrowserRefreshFailure ? error : new ModsBrowserRefreshFailure('web-api', error)))
		);
		refreshedCount += parsed.length;
	}

	return refreshedCount;
});

export interface ModsBrowserRefreshDeps {
	catalogueOptions?: ModsBrowserCatalogueBuildOptions;
	refreshFromSteamworks?: Effect.Effect<{ discoveredCount: number }, ModsBrowserRefreshFailure>;
	refreshFromWebApi?: Effect.Effect<number, ModsBrowserRefreshFailure>;
}

function refreshFailureMessage(error: unknown): string {
	if (error instanceof ModsBrowserRefreshFailure && error.cause instanceof Error) {
		return `${error.message}: ${error.cause.message}`;
	}
	return error instanceof Error ? error.message : String(error);
}

export const refreshModsBrowserCatalogueProgram = Effect.fnUntraced(function* (
	request: ModsBrowserRefreshRequest,
	steamworksReady: boolean,
	deps: ModsBrowserRefreshDeps = {}
): Effect.fn.Return<ModsBrowserRefreshResult> {
	if (request.mode === 'steamworks' && !steamworksReady) {
		const catalogue = yield* getModsBrowserCatalogueProgram(steamworksReady, deps.catalogueOptions);
		return {
			catalogue,
			message:
				'Steamworks is not ready, so new Workshop items cannot be discovered. Showing the bundled/local catalogue; use the Web API refresh to re-check known items.',
			mode: request.mode,
			status: 'steamworks-unavailable' as const
		};
	}

	const buildCatalogue = () => getModsBrowserCatalogueProgram(steamworksReady, deps.catalogueOptions);

	if (request.mode === 'steamworks') {
		const refreshed = yield* Effect.result(deps.refreshFromSteamworks ?? refreshModsBrowserCatalogueFromSteamworks());
		const catalogue = yield* buildCatalogue();
		if (Result.isFailure(refreshed)) {
			log.warn('Mods Browser steamworks refresh failed', refreshed.failure);
			return {
				catalogue,
				message: `Refresh failed: ${refreshFailureMessage(refreshed.failure)}. Showing the existing catalogue.`,
				mode: request.mode,
				status: 'failed' as const
			};
		}
		return {
			catalogue,
			message: `Steamworks discovery finished with ${refreshed.success.discoveredCount} Mods-tagged Workshop items in the catalogue.`,
			mode: request.mode,
			status: 'updated' as const
		};
	}

	const refreshed = yield* Effect.result(deps.refreshFromWebApi ?? refreshModsBrowserCatalogueFromWebApi());
	const catalogue = yield* buildCatalogue();
	if (Result.isFailure(refreshed)) {
		log.warn('Mods Browser web-api refresh failed', refreshed.failure);
		return {
			catalogue,
			message: `Refresh failed: ${refreshFailureMessage(refreshed.failure)}. Showing the existing catalogue.`,
			mode: request.mode,
			status: 'failed' as const
		};
	}
	return {
		catalogue,
		message: `Re-checked ${refreshed.success} known Workshop items against the Steam Web API. This cannot discover items that are not already in the catalogue.`,
		mode: request.mode,
		status: 'updated' as const
	};
});
