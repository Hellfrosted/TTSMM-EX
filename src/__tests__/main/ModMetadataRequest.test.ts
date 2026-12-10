import { Effect, Layer } from 'effect';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeReadModMetadataRequest } from '../../main/ipc/mod-metadata-request';
import { parseReadModMetadataPayload } from '../../main/ipc/mod-validation';
import { createWorkshopPotentialMod, getRawWorkshopDetailsForList, populateWorkshopModMetadata } from '../../main/mod-workshop-metadata';
import { SteamPersonaCache } from '../../main/steam-persona-cache';
import Steamworks, { type SteamUGCDetails, UGCItemState } from '../../main/steamworks';
import { WorkshopMetadataLookupFailure } from '../../main/workshop-errors';
import workshopSnapshotData from '../../main/workshop-snapshot.json';
import { ValidChannel } from '../../shared/ipc';

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('mod metadata request normalization', () => {
	it('normalizes validated metadata payloads into inventory scan facts', () => {
		const payload = parseReadModMetadataPayload(ValidChannel.READ_MOD_METADATA, 'C:\\mods', [
			'workshop:42',
			'local:BundleId',
			'workshop:not-a-number',
			'workshop:0007'
		]);

		const request = normalizeReadModMetadataRequest(payload);

		expect(request).toEqual({
			knownWorkshopMods: [42n, 7n],
			localPath: 'C:\\mods',
			treatNuterraSteamBetaAsEquivalent: undefined
		});
	});

	it('times out a workshop details lookup whose callbacks never fire', async () => {
		vi.useFakeTimers();
		vi.spyOn(Steamworks, 'getUGCDetails').mockImplementation(() => undefined);
		try {
			const lookup = Effect.runPromise(getRawWorkshopDetailsForList([BigInt(42), BigInt(77)]));
			const assertion = expect(lookup).rejects.toMatchObject({
				_tag: 'WorkshopMetadataLookupFailure',
				workshopIDs: [BigInt(42), BigInt(77)],
				cause: expect.objectContaining({ message: expect.stringContaining('timed out') })
			} satisfies Partial<WorkshopMetadataLookupFailure>);
			await vi.advanceTimersByTimeAsync(120_000);
			await assertion;
		} finally {
			vi.useRealTimers();
		}
	});

	it('preserves metadata scan options after transport validation', () => {
		const payload = parseReadModMetadataPayload(ValidChannel.READ_MOD_METADATA, undefined, [], true);

		const request = normalizeReadModMetadataRequest(payload);

		expect(request).toEqual({
			knownWorkshopMods: [],
			localPath: undefined,
			treatNuterraSteamBetaAsEquivalent: true
		});
	});
});

describe('bundled workshop snapshot', () => {
	const snapshotEntry = workshopSnapshotData.items[0]!;
	const snapshotWorkshopId = BigInt(snapshotEntry.workshopID);

	it('serves snapshot details without calling Steamworks', async () => {
		const getUGCDetails = vi.spyOn(Steamworks, 'getUGCDetails').mockImplementation(() => undefined);

		const details = await Effect.runPromise(getRawWorkshopDetailsForList([snapshotWorkshopId]));

		expect(getUGCDetails).not.toHaveBeenCalled();
		expect(details).toHaveLength(1);
		expect(details[0]?.publishedFileId).toBe(snapshotWorkshopId);
		expect(details[0]?.title).toBe(snapshotEntry.title);
		expect(details[0]?.children).toEqual(snapshotEntry.children.map((childId) => BigInt(childId)));
	});

	it('fetches only workshop ids missing from the bundled snapshot', async () => {
		const fetchedDetail = { publishedFileId: 42n, result: 1, title: 'Fetched' } as unknown as SteamUGCDetails;
		const getUGCDetails = vi.spyOn(Steamworks, 'getUGCDetails').mockImplementation((_workshopIds, success) => {
			success([fetchedDetail]);
		});

		const details = await Effect.runPromise(getRawWorkshopDetailsForList([snapshotWorkshopId, 42n]));

		expect(getUGCDetails).toHaveBeenCalledWith(['42'], expect.any(Function), expect.any(Function));
		expect(details.map((detail) => detail.publishedFileId)).toEqual([snapshotWorkshopId, 42n]);
	});

	it('uses the snapshot author name without resolving the persona', async () => {
		const namedEntry = workshopSnapshotData.items.find((item) => item.authorName)!;
		const details = await Effect.runPromise(getRawWorkshopDetailsForList([BigInt(namedEntry.workshopID)]));
		const mod = createWorkshopPotentialMod(BigInt(namedEntry.workshopID));
		const failingPersonaCache = Layer.succeed(SteamPersonaCache)({
			resolve: () => Effect.die(new Error('persona resolve must not be called for snapshot authors'))
		});

		await Effect.runPromise(populateWorkshopModMetadata(mod, details[0]).pipe(Effect.provide(failingPersonaCache)));

		expect(mod.authors).toEqual([namedEntry.authorName]);
		expect(mod.name).toBe(namedEntry.title);
	});

	it('refetches snapshot entries the local Steam client marks as needing update', async () => {
		vi.spyOn(Steamworks, 'ugcGetItemState').mockReturnValue(UGCItemState.NeedsUpdate);
		vi.spyOn(Steamworks, 'ugcGetItemInstallInfo').mockReturnValue(undefined);
		const fetchedDetail = { publishedFileId: snapshotWorkshopId, result: 1, title: 'Fresh' } as unknown as SteamUGCDetails;
		const getUGCDetails = vi.spyOn(Steamworks, 'getUGCDetails').mockImplementation((_workshopIds, success) => {
			success([fetchedDetail]);
		});

		const details = await Effect.runPromise(getRawWorkshopDetailsForList([snapshotWorkshopId]));

		expect(getUGCDetails).toHaveBeenCalledWith([snapshotEntry.workshopID], expect.any(Function), expect.any(Function));
		expect(details[0]?.title).toBe('Fresh');
	});

	it('refetches snapshot entries whose installed copy is newer than the snapshot', async () => {
		vi.spyOn(Steamworks, 'ugcGetItemState').mockReturnValue(UGCItemState.Subscribed | UGCItemState.Installed);
		vi.spyOn(Steamworks, 'ugcGetItemInstallInfo').mockReturnValue({
			folder: 'C:\\mods',
			sizeOnDisk: '0',
			timestamp: snapshotEntry.timeUpdated + 1
		});
		const fetchedDetail = { publishedFileId: snapshotWorkshopId, result: 1, title: 'Fresh' } as unknown as SteamUGCDetails;
		const getUGCDetails = vi.spyOn(Steamworks, 'getUGCDetails').mockImplementation((_workshopIds, success) => {
			success([fetchedDetail]);
		});

		const details = await Effect.runPromise(getRawWorkshopDetailsForList([snapshotWorkshopId]));

		expect(getUGCDetails).toHaveBeenCalledTimes(1);
		expect(details[0]?.title).toBe('Fresh');
	});

	it('serves snapshot entries whose installed copy is not newer than the snapshot', async () => {
		vi.spyOn(Steamworks, 'ugcGetItemState').mockReturnValue(UGCItemState.Subscribed | UGCItemState.Installed);
		vi.spyOn(Steamworks, 'ugcGetItemInstallInfo').mockReturnValue({
			folder: 'C:\\mods',
			sizeOnDisk: '0',
			timestamp: snapshotEntry.timeUpdated
		});
		const getUGCDetails = vi.spyOn(Steamworks, 'getUGCDetails').mockImplementation(() => undefined);

		const details = await Effect.runPromise(getRawWorkshopDetailsForList([snapshotWorkshopId]));

		expect(getUGCDetails).not.toHaveBeenCalled();
		expect(details[0]?.title).toBe(snapshotEntry.title);
	});
});
