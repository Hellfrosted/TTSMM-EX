import { Duration, Effect } from 'effect';
import log from 'electron-log';
import type { ModData } from '../model';
import { createWorkshopPlaceholderMod } from '../model';
import { SteamPersonaCache } from './steam-persona-cache';
import Steamworks, { type SteamUGCDetails, UGCItemState } from './steamworks';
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
	previewURL: string;
	result: number;
	steamIDOwner: string;
	tagsDisplayNames: string[];
	timeAddedToUserList: number;
	timeCreated: number;
	timeUpdated: number;
	title: string;
	visibility: number;
	workshopID: string;
}

type SteamUGCDetailsWithSnapshotAuthor = SteamUGCDetails & { readonly authorName?: string | null };

// Bundled snapshot of TerraTech workshop metadata (see
// scripts/ship-workshop-data.ts). The scene is stable, so known items are
// served from here; only missing or locally-stale ids are fetched from Steam.
const workshopSnapshotById = new Map<string, WorkshopSnapshotEntry>(
	(workshopSnapshotData.items as WorkshopSnapshotEntry[]).map((entry) => [entry.workshopID, entry])
);

function hasLocalUpdateSignal(entry: WorkshopSnapshotEntry): boolean {
	const state = Steamworks.ugcGetItemState(BigInt(entry.workshopID));
	if ((state & UGCItemState.NeedsUpdate) !== 0) {
		return true;
	}
	const installInfo = Steamworks.ugcGetItemInstallInfo(BigInt(entry.workshopID));
	return installInfo !== undefined && installInfo.timestamp > entry.timeUpdated;
}

// Staleness is answered locally: the Steam client already tracks workshop
// state (NeedsUpdate bit, installed-copy timestamp) without us fetching
// anything. Only entries it flags are refetched from Steam.
function isSnapshotEntryStale(entry: WorkshopSnapshotEntry): boolean {
	try {
		return hasLocalUpdateSignal(entry);
	} catch {
		return false;
	}
}

function getSnapshotWorkshopDetails(workshopID: bigint): SteamUGCDetailsWithSnapshotAuthor | undefined {
	const entry = workshopSnapshotById.get(workshopID.toString());
	if (!entry) {
		return undefined;
	}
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
		publishedFileId: workshopID,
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
		visibility: entry.visibility as SteamUGCDetails['visibility'],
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
						log.error(`Failed to fetch mod details for workshop mods ${workshopIDs}`);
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
	workshopIDs: bigint[]
): Effect.fn.Return<SteamUGCDetails[], WorkshopMetadataLookupFailure> {
	const missingWorkshopIDs = workshopIDs.filter((workshopID) => {
		const entry = workshopSnapshotById.get(workshopID.toString());
		return !entry || isSnapshotEntryStale(entry);
	});
	const fetchedDetails = missingWorkshopIDs.length > 0 ? yield* fetchRawWorkshopDetailsForList(missingWorkshopIDs) : [];
	const fetchedById = new Map(fetchedDetails.map((detail) => [detail.publishedFileId.toString(), detail]));
	return workshopIDs.flatMap((workshopID) => {
		const detail = fetchedById.get(workshopID.toString()) ?? getSnapshotWorkshopDetails(workshopID);
		return detail ? [detail] : [];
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
	const author = snapshotAuthor ?? (yield* (yield* SteamPersonaCache).resolve(steamUGCDetails.steamIDOwner));
	if (author !== undefined) {
		potentialMod.authors = [author];
	}
});

export const getWorkshopDetailsMap = Effect.fnUntraced(function* (
	workshopIDs: Iterable<bigint>
): Effect.fn.Return<Map<bigint, SteamUGCDetails>> {
	const workshopDetailMap = new Map<bigint, SteamUGCDetails>();

	for (const workshopChunk of chunkWorkshopIds([...workshopIDs])) {
		if (workshopChunk.length === 0) {
			continue;
		}

		const workshopDetails = yield* getRawWorkshopDetailsForList(workshopChunk).pipe(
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

	return workshopDetailMap;
});
