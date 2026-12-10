import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Effect, Layer } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeReadModMetadataRequest } from '../../main/ipc/mod-metadata-request';
import { parseReadModMetadataPayload } from '../../main/ipc/mod-validation';
import { getRawWorkshopDetailsForList } from '../../main/mod-workshop-metadata';
import Steamworks, { type SteamUGCDetails, UGCItemState } from '../../main/steamworks';
import { WorkshopMetadataLookupFailure } from '../../main/workshop-errors';
import workshopSnapshotData from '../../main/workshop-snapshot.json';
import { ValidChannel } from '../../shared/ipc';
import { USER_DATA_DIR_OVERRIDE_ENV, WORKSHOP_ACF_PATH_ENV } from '../../shared/user-data';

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
		vi.stubEnv(USER_DATA_DIR_OVERRIDE_ENV, fs.mkdtempSync(path.join(os.tmpdir(), 'ttsmm-workshop-cache-')));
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
			vi.unstubAllEnvs();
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
	type ModWorkshopMetadataModule = typeof import('../../main/mod-workshop-metadata');
	type SteamworksModule = typeof import('../../main/steamworks');
	type SteamPersonaCacheModule = typeof import('../../main/steam-persona-cache');

	// Fresh module graph + temp user-data dir per test: the persistent
	// workshop metadata cache (module-level, file-backed) starts empty and
	// never touches the real user cache.
	let getRawWorkshopDetailsForList!: ModWorkshopMetadataModule['getRawWorkshopDetailsForList'];
	let populateWorkshopModMetadata!: ModWorkshopMetadataModule['populateWorkshopModMetadata'];
	let createWorkshopPotentialMod!: ModWorkshopMetadataModule['createWorkshopPotentialMod'];
	let FreshSteamworks!: SteamworksModule['default'];
	let FreshSteamPersonaCache!: SteamPersonaCacheModule['SteamPersonaCache'];
	let workshopCacheDir = '';

	const snapshotEntry = workshopSnapshotData.items[0]!;
	const snapshotWorkshopId = BigInt(snapshotEntry.workshopID);
	const snapshotGeneratedAtSec = Math.floor(Date.parse(workshopSnapshotData.generatedAt) / 1000);
	const manifestEntry = workshopSnapshotData.items.find((item) => item.manifest)!;

	async function writeWorkshopAcf(manifests: Record<string, string>) {
		const acfPath = path.join(workshopCacheDir, 'appworkshop_285920.acf');
		const blocks = Object.entries(manifests).map(
			([workshopID, manifest]) =>
				`\t\t"${workshopID}"\n\t\t{\n\t\t\t"size"\t\t"1"\n\t\t\t"timeupdated"\t\t"1"\n\t\t\t"manifest"\t\t"${manifest}"\n\t\t}`
		);
		await fs.promises.writeFile(acfPath, `"AppWorkshop"\n{\n\t"WorkshopItemsInstalled"\n\t{\n${blocks.join('\n')}\n\t}\n}\n`, 'utf8');
		vi.stubEnv(WORKSHOP_ACF_PATH_ENV, acfPath);
	}

	beforeEach(async () => {
		workshopCacheDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ttsmm-workshop-cache-'));
		vi.stubEnv(USER_DATA_DIR_OVERRIDE_ENV, workshopCacheDir);
		vi.resetModules();
		const [metadataModule, steamworksModule, personaModule] = await Promise.all([
			import('../../main/mod-workshop-metadata'),
			import('../../main/steamworks'),
			import('../../main/steam-persona-cache')
		]);
		getRawWorkshopDetailsForList = metadataModule.getRawWorkshopDetailsForList;
		populateWorkshopModMetadata = metadataModule.populateWorkshopModMetadata;
		createWorkshopPotentialMod = metadataModule.createWorkshopPotentialMod;
		FreshSteamworks = steamworksModule.default;
		FreshSteamPersonaCache = personaModule.SteamPersonaCache;
	});

	afterEach(async () => {
		vi.unstubAllEnvs();
		await fs.promises.rm(workshopCacheDir, { recursive: true, force: true });
	});

	function stubFreshLocalState() {
		vi.spyOn(FreshSteamworks, 'ugcGetItemState').mockReturnValue(UGCItemState.Subscribed | UGCItemState.Installed);
		vi.spyOn(FreshSteamworks, 'ugcGetItemInstallInfo').mockReturnValue({
			folder: 'C:\\mods',
			sizeOnDisk: '0',
			timestamp: snapshotGeneratedAtSec
		});
	}

	it('serves snapshot details without calling Steamworks', async () => {
		stubFreshLocalState();
		const getUGCDetails = vi.spyOn(FreshSteamworks, 'getUGCDetails').mockImplementation(() => undefined);

		const details = await Effect.runPromise(getRawWorkshopDetailsForList([snapshotWorkshopId]));

		expect(getUGCDetails).not.toHaveBeenCalled();
		expect(details).toHaveLength(1);
		expect(details[0]?.publishedFileId).toBe(snapshotWorkshopId);
		expect(details[0]?.title).toBe(snapshotEntry.title);
		expect(details[0]?.children).toEqual(snapshotEntry.children.map((childId) => BigInt(childId)));
	});

	it('fetches only workshop ids missing from the bundled snapshot', async () => {
		stubFreshLocalState();
		const fetchedDetail = { publishedFileId: 42n, result: 1, steamIDOwner: '123', title: 'Fetched' } as unknown as SteamUGCDetails;
		const getUGCDetails = vi.spyOn(FreshSteamworks, 'getUGCDetails').mockImplementation((_workshopIds, success) => {
			success([fetchedDetail]);
		});

		const details = await Effect.runPromise(getRawWorkshopDetailsForList([snapshotWorkshopId, 42n]));

		expect(getUGCDetails).toHaveBeenCalledWith(['42'], expect.any(Function), expect.any(Function));
		expect(details.map((detail) => detail.publishedFileId)).toEqual([snapshotWorkshopId, 42n]);
	});

	it('uses the snapshot author name without resolving the persona', async () => {
		stubFreshLocalState();
		const namedEntry = workshopSnapshotData.items.find((item) => item.authorName)!;
		const details = await Effect.runPromise(getRawWorkshopDetailsForList([BigInt(namedEntry.workshopID)]));
		const mod = createWorkshopPotentialMod(BigInt(namedEntry.workshopID));
		const failingPersonaCache = Layer.succeed(FreshSteamPersonaCache)({
			resolve: () => Effect.die(new Error('persona resolve must not be called for snapshot authors'))
		});

		await Effect.runPromise(populateWorkshopModMetadata(mod, details[0]).pipe(Effect.provide(failingPersonaCache)));

		expect(mod.authors).toEqual([namedEntry.authorName]);
		expect(mod.name).toBe(namedEntry.title);
	});

	it('refetches snapshot entries the local Steam client marks as needing update', async () => {
		vi.spyOn(FreshSteamworks, 'ugcGetItemState').mockReturnValue(UGCItemState.NeedsUpdate);
		vi.spyOn(FreshSteamworks, 'ugcGetItemInstallInfo').mockReturnValue(undefined);
		const fetchedDetail = {
			publishedFileId: snapshotWorkshopId,
			result: 1,
			steamIDOwner: '123',
			title: 'Fresh'
		} as unknown as SteamUGCDetails;
		const getUGCDetails = vi.spyOn(FreshSteamworks, 'getUGCDetails').mockImplementation((_workshopIds, success) => {
			success([fetchedDetail]);
		});

		const details = await Effect.runPromise(getRawWorkshopDetailsForList([snapshotWorkshopId]));

		expect(getUGCDetails).toHaveBeenCalledWith([snapshotEntry.workshopID], expect.any(Function), expect.any(Function));
		expect(details[0]?.title).toBe('Fresh');
	});

	it('refetches snapshot entries downloaded after the snapshot was generated', async () => {
		vi.spyOn(FreshSteamworks, 'ugcGetItemState').mockReturnValue(UGCItemState.Subscribed | UGCItemState.Installed);
		vi.spyOn(FreshSteamworks, 'ugcGetItemInstallInfo').mockReturnValue({
			folder: 'C:\\mods',
			sizeOnDisk: '0',
			timestamp: snapshotGeneratedAtSec + 1
		});
		const fetchedDetail = {
			publishedFileId: snapshotWorkshopId,
			result: 1,
			steamIDOwner: '123',
			title: 'Fresh'
		} as unknown as SteamUGCDetails;
		const getUGCDetails = vi.spyOn(FreshSteamworks, 'getUGCDetails').mockImplementation((_workshopIds, success) => {
			success([fetchedDetail]);
		});

		const firstDetails = await Effect.runPromise(getRawWorkshopDetailsForList([snapshotWorkshopId]));
		expect(firstDetails[0]?.title).toBe('Fresh');
		expect(getUGCDetails).toHaveBeenCalledTimes(1);

		// The refetched entry is persisted locally, so the next lookup in this
		// session serves it from cache even though the install-time signal
		// still says "downloaded after generation".
		const secondDetails = await Effect.runPromise(getRawWorkshopDetailsForList([snapshotWorkshopId]));
		expect(secondDetails[0]?.title).toBe('Fresh');
		expect(getUGCDetails).toHaveBeenCalledTimes(1);

		const cacheRaw = await fs.promises.readFile(path.join(workshopCacheDir, 'workshop-metadata-cache.json'), 'utf8');
		const cacheEntries = (JSON.parse(cacheRaw) as { entries: Array<{ workshopID: string }> }).entries;
		expect(cacheEntries.map((entry) => entry.workshopID)).toContain(snapshotEntry.workshopID);
	});

	it('serves snapshot entries whose manifest matches the installed copy even when downloaded after generation', async () => {
		await writeWorkshopAcf({ [manifestEntry.workshopID]: manifestEntry.manifest! });
		vi.spyOn(FreshSteamworks, 'ugcGetItemState').mockReturnValue(UGCItemState.Subscribed | UGCItemState.Installed);
		vi.spyOn(FreshSteamworks, 'ugcGetItemInstallInfo').mockReturnValue({
			folder: 'C:\\mods',
			sizeOnDisk: '0',
			timestamp: snapshotGeneratedAtSec + 100000
		});
		const getUGCDetails = vi.spyOn(FreshSteamworks, 'getUGCDetails').mockImplementation(() => undefined);

		const details = await Effect.runPromise(getRawWorkshopDetailsForList([BigInt(manifestEntry.workshopID)]));

		expect(getUGCDetails).not.toHaveBeenCalled();
		expect(details[0]?.title).toBe(manifestEntry.title);
	});

	it('refetches snapshot entries whose installed manifest differs from the snapshot', async () => {
		await writeWorkshopAcf({ [manifestEntry.workshopID]: '999999999999999999' });
		stubFreshLocalState();
		const fetchedDetail = {
			publishedFileId: BigInt(manifestEntry.workshopID),
			result: 1,
			steamIDOwner: '123',
			title: 'Fresh'
		} as unknown as SteamUGCDetails;
		const getUGCDetails = vi.spyOn(FreshSteamworks, 'getUGCDetails').mockImplementation((_workshopIds, success) => {
			success([fetchedDetail]);
		});

		const details = await Effect.runPromise(getRawWorkshopDetailsForList([BigInt(manifestEntry.workshopID)]));

		expect(getUGCDetails).toHaveBeenCalledWith([manifestEntry.workshopID], expect.any(Function), expect.any(Function));
		expect(details[0]?.title).toBe('Fresh');
	});
});
