import { Duration, Effect } from 'effect';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { USER_DATA_DIR_OVERRIDE_ENV } from '../../shared/user-data';
import {
	createGetModsBrowserCatalogueHandler,
	createRefreshModsBrowserCatalogueHandler,
	type ModsBrowserHandlerServices
} from '../../main/ipc/mods-browser-handlers';
import { parseModsBrowserRefreshRequest } from '../../main/ipc/mods-browser-validation';
import {
	buildModsBrowserCatalogue,
	type ModsBrowserRuntimeState,
	parseWorkshopEntriesFromPublishedFileDetails,
	refreshModsBrowserCatalogueFromSteamworks,
	refreshModsBrowserCatalogueFromWebApi,
	refreshModsBrowserCatalogueProgram
} from '../../main/mods-browser';
import type { WorkshopMetadataCacheEntry } from '../../main/mod-workshop-metadata';
import { ModsBrowserRefreshFailure, WorkshopPagingFailure, WorkshopPagingStalled } from '../../main/workshop-errors';
import { ValidChannel } from '../../shared/ipc';
import type { SteamworksStatus } from '../../shared/ipc';
import { UGCItemVisibility } from '../../main/steamworks';
import workshopSnapshotData from '../../main/workshop-snapshot.json';
import { createWorkshopDetails } from './test-utils';

function makeEntry(overrides: Partial<WorkshopMetadataCacheEntry> = {}): WorkshopMetadataCacheEntry {
	return {
		authorName: 'Author',
		children: [],
		description: 'Description',
		fetchedAt: 1000,
		fileSize: 2048,
		manifest: '111',
		previewURL: 'https://example.test/preview.jpg',
		result: 1,
		steamIDOwner: '76561198000000000',
		tagsDisplayNames: ['Mods'],
		timeAddedToUserList: 0,
		timeCreated: 100,
		timeUpdated: 200,
		title: 'A mod',
		visibility: UGCItemVisibility.Public,
		workshopID: '2052075480',
		...overrides
	};
}

const readyStatus: SteamworksStatus = { inited: true, readiness: { kind: 'ready', retryable: false } };
const notReadyStatus: SteamworksStatus = { inited: false, readiness: { kind: 'steam-not-running', retryable: true } };

describe('buildModsBrowserCatalogue', () => {
	it('enriches entries with Steamworks runtime state and resolves dependency names from the catalogue', () => {
		const entries = [
			makeEntry({ children: ['2087949431', '9999999999'], title: 'Parent mod', workshopID: '2052075480' }),
			makeEntry({ title: 'Child mod', workshopID: '2087949431' })
		];
		const catalogue = buildModsBrowserCatalogue({
			entries,
			fetchedAt: 42,
			readRuntimeState: (workshopID) =>
				workshopID === 2052075480n
					? { downloadPending: false, downloading: false, installed: true, needsUpdate: true, subscribed: true }
					: { downloadPending: null, downloading: null, installed: false, needsUpdate: null, subscribed: false },
			steamworksReady: true
		});

		expect(catalogue.fetchedAt).toBe(42);
		expect(catalogue.snapshotGeneratedAt).toBe(workshopSnapshotData.generatedAt);
		expect(catalogue.warnings).toEqual([]);
		expect(catalogue.items[0]).toMatchObject({
			dependencyIds: ['2087949431', '9999999999'],
			dependencyNames: { '2087949431': 'Child mod' },
			installed: true,
			needsUpdate: true,
			subscribed: true,
			workshopId: '2052075480'
		});
		expect(catalogue.items[1]).toMatchObject({ installed: false, subscribed: false });
	});

	it('reports unknown state with a warning when Steamworks is not ready', () => {
		const readRuntimeState = vi.fn<(workshopID: bigint) => ModsBrowserRuntimeState>(() => {
			throw new Error('must not be called');
		});
		const catalogue = buildModsBrowserCatalogue({ entries: [makeEntry()], readRuntimeState, steamworksReady: false });

		expect(readRuntimeState).not.toHaveBeenCalled();
		expect(catalogue.items[0]).toMatchObject({ installed: null, subscribed: null });
		expect(catalogue.warnings).toHaveLength(1);
		expect(catalogue.warnings[0]).toContain('Steamworks is not ready');
	});

	it('does not surface a raw SteamID owner as an author name', () => {
		const catalogue = buildModsBrowserCatalogue({
			entries: [makeEntry({ authorName: '76561198000000000' })],
			steamworksReady: false
		});
		expect(catalogue.items[0]?.authorName).toBeUndefined();
	});

	it('includes cached Mods-tagged entries but excludes cached non-Mod entries from the catalogue', async () => {
		const cacheDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ttsmm-mods-browser-'));
		vi.stubEnv(USER_DATA_DIR_OVERRIDE_ENV, cacheDir);
		vi.resetModules();
		try {
			const cachedEntries = [
				makeEntry({ tagsDisplayNames: ['Mods', 'Blocks'], title: 'Cached Mods Item', workshopID: '4000000001' }),
				makeEntry({ tagsDisplayNames: ['Artwork'], title: 'Cached Non-Mod Item', workshopID: '4000000002' })
			];
			await fs.promises.writeFile(
				path.join(cacheDir, 'workshop-metadata-cache.json'),
				JSON.stringify({ entries: cachedEntries, version: 1 }),
				'utf8'
			);

			const metadataModule = await import('../../main/mod-workshop-metadata');
			const catalogueIds = metadataModule.getWorkshopCatalogueEntries().map((entry) => entry.workshopID);

			expect(catalogueIds).toContain('4000000001');
			expect(catalogueIds).not.toContain('4000000002');
			expect(catalogueIds).toContain(workshopSnapshotData.items[0].workshopID);
		} finally {
			vi.unstubAllEnvs();
			await fs.promises.rm(cacheDir, { recursive: true, force: true });
		}
	});

	it('fails the catalogue upsert when the metadata cache cannot be written', async () => {
		const cacheDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ttsmm-mods-browser-'));
		const cacheBlocker = path.join(cacheDir, 'not-a-directory');
		await fs.promises.writeFile(cacheBlocker, 'blocker', 'utf8');
		vi.stubEnv(USER_DATA_DIR_OVERRIDE_ENV, cacheBlocker);
		vi.resetModules();
		try {
			const metadataModule = await import('../../main/mod-workshop-metadata');
			const attempt = Effect.runPromise(
				metadataModule.upsertWorkshopCatalogueEntries([
					makeEntry({ fetchedAt: Date.now() + 1000, tagsDisplayNames: ['Mods'], workshopID: '4000000003' })
				])
			);

			await expect(attempt).rejects.toThrow(expect.anything());
		} finally {
			vi.unstubAllEnvs();
			await fs.promises.rm(cacheDir, { recursive: true, force: true });
		}
	});

	it('builds the full bundled snapshot catalogue when no entries are injected', async () => {
		const cacheDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ttsmm-mods-browser-'));
		vi.stubEnv(USER_DATA_DIR_OVERRIDE_ENV, cacheDir);
		vi.resetModules();
		try {
			const freshModule = await import('../../main/mods-browser');
			const catalogue = freshModule.buildModsBrowserCatalogue({ steamworksReady: false });
			expect(catalogue.items).toHaveLength(workshopSnapshotData.items.length);
			const snapshotIds = new Set(workshopSnapshotData.items.map((item) => item.workshopID));
			expect(catalogue.items.every((item) => snapshotIds.has(item.workshopId))).toBe(true);
		} finally {
			vi.unstubAllEnvs();
			await fs.promises.rm(cacheDir, { recursive: true, force: true });
		}
	});
});

describe('parseWorkshopEntriesFromPublishedFileDetails', () => {
	it('maps Web API details onto catalogue entries while preserving children and author from the previous entry', () => {
		const previous = makeEntry({ authorName: 'Exund', children: ['2087949431'], workshopID: '2052075480' });
		const entries = parseWorkshopEntriesFromPublishedFileDetails(
			{
				response: {
					publishedfiledetails: [
						{
							creator: '76561198000000001',
							description: 'Fresh description',
							file_size: '4096',
							hcontent_file: '222',
							preview_url: 'https://example.test/new.jpg',
							publishedfileid: '2052075480',
							result: 1,
							tags: [{ tag: 'Mods' }, { tag: 'Skins' }],
							time_created: 111,
							time_updated: 222,
							title: 'Renamed mod',
							visibility: 0
						},
						{ publishedfileid: '9999999999', result: 9 },
						{ publishedfileid: '1234567890', result: 1, title: 'Unknown to catalogue' }
					]
				}
			},
			new Map([[previous.workshopID, previous]]),
			5000
		);

		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			authorName: 'Exund',
			children: ['2087949431'],
			description: 'Fresh description',
			fetchedAt: 5000,
			fileSize: 4096,
			// Preserved children were verified against manifest 111, so the
			// changed manifest 222 is not adopted (see toRefreshedCatalogueEntry).
			manifest: '111',
			previewURL: 'https://example.test/new.jpg',
			steamIDOwner: '76561198000000001',
			tagsDisplayNames: ['Mods', 'Skins'],
			timeCreated: 111,
			timeUpdated: 222,
			title: 'Renamed mod',
			workshopID: '2052075480'
		});
	});

	it('throws a typed refresh failure for a malformed payload', () => {
		expect(() => parseWorkshopEntriesFromPublishedFileDetails({ response: {} }, new Map(), 0)).toThrow(ModsBrowserRefreshFailure);
	});

	it('accepts numeric file sizes and treats a present empty tag list as authoritative', () => {
		const previous = makeEntry({ fileSize: 111, tagsDisplayNames: ['Mods', 'Skins'], workshopID: '2052075480' });
		const entries = parseWorkshopEntriesFromPublishedFileDetails(
			{
				response: {
					publishedfiledetails: [{ file_size: 8192, publishedfileid: '2052075480', result: 1, tags: [], title: 'Resized mod' }]
				}
			},
			new Map([[previous.workshopID, previous]]),
			5000
		);

		expect(entries[0]).toMatchObject({ fileSize: 8192, tagsDisplayNames: [], title: 'Resized mod' });
	});

	it('never adopts a changed manifest on the Web API path, even from an empty dependency list', () => {
		const previous = makeEntry({ children: [], manifest: '111', workshopID: '2052075480' });
		const entries = parseWorkshopEntriesFromPublishedFileDetails(
			{ response: { publishedfiledetails: [{ hcontent_file: '222', publishedfileid: '2052075480', result: 1, title: 'New version' }] } },
			new Map([[previous.workshopID, previous]]),
			5000
		);

		// The new version may have added dependencies the Web API did not
		// return; keeping manifest 111 keeps the entry manifest-stale for an
		// installed 222 copy so Steamworks details get fetched.
		expect(entries[0]?.manifest).toBe('111');
		expect(entries[0]?.children).toEqual([]);
	});

	it('keeps previous tags when the response has no tags field', () => {
		const previous = makeEntry({ tagsDisplayNames: ['Mods'], workshopID: '2052075480' });
		const entries = parseWorkshopEntriesFromPublishedFileDetails(
			{ response: { publishedfiledetails: [{ publishedfileid: '2052075480', result: 1, title: 'Untagged field mod' }] } },
			new Map([[previous.workshopID, previous]]),
			5000
		);

		expect(entries[0]?.tagsDisplayNames).toEqual(['Mods']);
	});
});

describe('refreshModsBrowserCatalogueFromWebApi', () => {
	it('fetches known ids in pages and upserts the parsed entries', async () => {
		const entries = [makeEntry({ workshopID: '2052075480' }), makeEntry({ workshopID: '2087949431' })];
		const fetchPage = vi.fn<(ids: string[]) => Effect.Effect<unknown, ModsBrowserRefreshFailure>>((ids) =>
			Effect.succeed({
				response: {
					publishedfiledetails: ids.map((id) => ({
						file_size: '10',
						publishedfileid: id,
						result: 1,
						title: `Title ${id}`
					}))
				}
			})
		);
		const upsertEntries = vi.fn<(next: readonly WorkshopMetadataCacheEntry[]) => Effect.Effect<void, unknown>>(() => Effect.void);

		const refreshedCount = await Effect.runPromise(
			refreshModsBrowserCatalogueFromWebApi({
				fetchPage,
				getEntries: () => entries,
				now: () => 777,
				upsertEntries
			})
		);

		expect(refreshedCount).toBe(2);
		expect(fetchPage).toHaveBeenCalledWith(['2052075480', '2087949431']);
		expect(upsertEntries).toHaveBeenCalledTimes(1);
		expect(upsertEntries.mock.calls[0]?.[0].map((entry) => entry.title)).toEqual(['Title 2052075480', 'Title 2087949431']);
		expect(upsertEntries.mock.calls[0]?.[0][0]?.fetchedAt).toBe(777);
	});

	it('upserts after each chunk instead of accumulating to the end', async () => {
		const entries = Array.from({ length: 51 }, (_, index) => makeEntry({ workshopID: String(2000000000 + index) }));
		const fetchPage = vi.fn<(ids: string[]) => Effect.Effect<unknown, ModsBrowserRefreshFailure>>((ids) =>
			Effect.succeed({
				response: {
					publishedfiledetails: ids.map((id) => ({ publishedfileid: id, result: 1, title: `Title ${id}` }))
				}
			})
		);
		const upsertEntries = vi.fn<(next: readonly WorkshopMetadataCacheEntry[]) => Effect.Effect<void, unknown>>(() => Effect.void);

		const refreshedCount = await Effect.runPromise(
			refreshModsBrowserCatalogueFromWebApi({
				fetchPage,
				getEntries: () => entries,
				now: () => 777,
				upsertEntries
			})
		);

		expect(refreshedCount).toBe(51);
		expect(upsertEntries).toHaveBeenCalledTimes(2);
		expect(upsertEntries.mock.calls[0]?.[0]).toHaveLength(50);
		expect(upsertEntries.mock.calls[1]?.[0]).toHaveLength(1);
	});

	it('fails with a web-api timeout after the overall deadline, keeping earlier chunks persisted', async () => {
		const entries = Array.from({ length: 51 }, (_, index) => makeEntry({ workshopID: String(2000000000 + index) }));
		let clock = 0;
		const fetchPage = vi.fn<(ids: string[]) => Effect.Effect<unknown, ModsBrowserRefreshFailure>>((ids) =>
			Effect.sync(() => {
				clock = 121_000;
				return {
					response: {
						publishedfiledetails: ids.map((id) => ({ publishedfileid: id, result: 1, title: `Title ${id}` }))
					}
				};
			})
		);
		const upsertEntries = vi.fn<(next: readonly WorkshopMetadataCacheEntry[]) => Effect.Effect<void, unknown>>(() => Effect.void);

		const attempt = Effect.runPromise(
			refreshModsBrowserCatalogueFromWebApi({
				fetchPage,
				getEntries: () => entries,
				now: () => clock,
				upsertEntries
			})
		);

		await expect(attempt).rejects.toMatchObject({
			cause: expect.objectContaining({ message: expect.stringContaining('timed out') })
		});
		await expect(attempt).rejects.toBeInstanceOf(ModsBrowserRefreshFailure);
		expect(fetchPage).toHaveBeenCalledTimes(1);
		expect(upsertEntries).toHaveBeenCalledTimes(1);
		expect(upsertEntries.mock.calls[0]?.[0]).toHaveLength(50);
	});
});

describe('refreshModsBrowserCatalogueFromSteamworks', () => {
	it('enumerates pages until the reported total and fetches details for discovered ids', async () => {
		const fetchDetails = vi.fn<(ids: bigint[]) => Effect.Effect<unknown, unknown>>(() => Effect.succeed([]));
		const flushCatalogueCache = vi.fn<() => Effect.Effect<void, unknown>>(() => Effect.void);
		const result = await Effect.runPromise(
			refreshModsBrowserCatalogueFromSteamworks({
				fetchDetails,
				flushCatalogueCache,
				fetchPage: (pageNum) =>
					Effect.succeed({
						items: (pageNum === 1 ? [2052075480n, 2087949431n] : [3000000001n]).map((publishedFileId) =>
							createWorkshopDetails({ publishedFileId })
						),
						numReturned: pageNum === 1 ? 2 : 1,
						totalItems: 3
					})
			})
		);

		expect(result.discoveredCount).toBe(3);
		expect(fetchDetails).toHaveBeenCalledWith([2052075480n, 2087949431n, 3000000001n]);
		expect(flushCatalogueCache).toHaveBeenCalledTimes(1);
	});

	it('keeps detail-fetch failures distinct from paging failures', async () => {
		const failure = await Effect.runPromise(
			refreshModsBrowserCatalogueFromSteamworks({
				fetchDetails: () => Effect.fail(new Error('details lookup exploded')),
				fetchPage: () =>
					Effect.succeed({
						items: [createWorkshopDetails({ publishedFileId: 2052075480n })],
						numReturned: 1,
						totalItems: 1
					}),
				flushCatalogueCache: () => Effect.void
			}).pipe(Effect.catch((error) => Effect.succeed(error)))
		);

		expect(failure).toBeInstanceOf(ModsBrowserRefreshFailure);
		expect(failure.cause).not.toBeInstanceOf(WorkshopPagingFailure);
		expect(failure.cause).toMatchObject({ message: 'details lookup exploded' });
	});

	it('reports failure when the catalogue cache cannot be flushed after discovery', async () => {
		const attempt = Effect.runPromise(
			refreshModsBrowserCatalogueFromSteamworks({
				fetchDetails: () => Effect.succeed([]),
				fetchPage: () =>
					Effect.succeed({
						items: [createWorkshopDetails({ publishedFileId: 2052075480n })],
						numReturned: 1,
						totalItems: 1
					}),
				flushCatalogueCache: () => Effect.fail(new Error('disk full'))
			})
		);

		await expect(attempt).rejects.toBeInstanceOf(ModsBrowserRefreshFailure);
		await expect(attempt).rejects.toMatchObject({ cause: expect.objectContaining({ message: 'disk full' }) });
	});

	it('fails with a typed paging stall when pages stop making progress', async () => {
		const attempt = Effect.runPromise(
			refreshModsBrowserCatalogueFromSteamworks({
				fetchDetails: () => Effect.succeed([]),
				fetchPage: () =>
					Effect.succeed({
						items: [createWorkshopDetails({ publishedFileId: 2052075480n })],
						numReturned: 1,
						totalItems: 10
					})
			})
		);

		await expect(attempt).rejects.toBeInstanceOf(ModsBrowserRefreshFailure);
		await expect(attempt).rejects.toMatchObject({ cause: expect.any(WorkshopPagingStalled) });
	});

	it('fails instead of reporting a partial discovery when a page comes back empty before the reported total', async () => {
		const fetchDetails = vi.fn<(ids: bigint[]) => Effect.Effect<unknown, unknown>>(() => Effect.succeed([]));
		const attempt = Effect.runPromise(
			refreshModsBrowserCatalogueFromSteamworks({
				fetchDetails,
				fetchPage: (pageNum) =>
					Effect.succeed({
						items: pageNum === 1 ? [createWorkshopDetails({ publishedFileId: 2052075480n })] : [],
						numReturned: pageNum === 1 ? 1 : 0,
						totalItems: 10
					})
			})
		);

		await expect(attempt).rejects.toBeInstanceOf(ModsBrowserRefreshFailure);
		await expect(attempt).rejects.toMatchObject({ cause: expect.any(WorkshopPagingStalled) });
		expect(fetchDetails).not.toHaveBeenCalled();
	});

	it('fails with a typed paging stall when the overall discovery deadline passes even though pages keep succeeding', async () => {
		vi.useFakeTimers();
		try {
			const attempt = Effect.runPromise(
				refreshModsBrowserCatalogueFromSteamworks({
					fetchPage: (pageNum) =>
						Effect.sleep(Duration.seconds(40)).pipe(
							Effect.as({
								items: [createWorkshopDetails({ publishedFileId: BigInt(pageNum) })],
								numReturned: 1,
								totalItems: 10_000
							})
						)
				}).pipe(Effect.flip)
			);

			await vi.advanceTimersByTimeAsync(3 * 60_000 + 1_000);
			const error = await attempt;

			expect(error).toBeInstanceOf(ModsBrowserRefreshFailure);
			expect(error.cause).toBeInstanceOf(WorkshopPagingStalled);
			expect(error.cause).toMatchObject({ pageNum: 0, reason: 'timeout' });
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('refreshModsBrowserCatalogueProgram', () => {
	it('reports steamworks-unavailable without attempting discovery when Steamworks is not ready', async () => {
		const result = await Effect.runPromise(
			refreshModsBrowserCatalogueProgram({ mode: 'steamworks' }, false, {
				catalogueOptions: { entries: [makeEntry()] }
			})
		);

		expect(result.status).toBe('steamworks-unavailable');
		expect(result.message).toContain('Steamworks is not ready');
		expect(result.catalogue.items).toHaveLength(1);
		expect(result.catalogue.items[0]).toMatchObject({ title: 'A mod', workshopId: '2052075480' });
	});

	it('reports a failed refresh with the existing catalogue when the refresh effect fails', async () => {
		const result = await Effect.runPromise(
			refreshModsBrowserCatalogueProgram({ mode: 'web-api' }, true, {
				catalogueOptions: { entries: [makeEntry()], steamworksReady: true },
				refreshFromWebApi: Effect.fail(new ModsBrowserRefreshFailure('web-api', new Error('HTTP 500')))
			})
		);

		expect(result.status).toBe('failed');
		expect(result.message).toContain('HTTP 500');
		expect(result.catalogue.items).toHaveLength(1);
		expect(result.catalogue.items[0]).toMatchObject({ title: 'A mod', workshopId: '2052075480' });
	});

	it('reports the discovered count after a successful Steamworks refresh', async () => {
		const result = await Effect.runPromise(
			refreshModsBrowserCatalogueProgram({ mode: 'steamworks' }, true, {
				catalogueOptions: { entries: [makeEntry()], steamworksReady: true },
				refreshFromSteamworks: Effect.succeed({ discoveredCount: 401 })
			})
		);

		expect(result.status).toBe('updated');
		expect(result.message).toContain('401 Mods-tagged Workshop items');
	});
});

describe('mods browser IPC handlers', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('validates refresh requests and rejects unknown modes or excess properties', () => {
		expect(parseModsBrowserRefreshRequest(ValidChannel.MODS_BROWSER_REFRESH, { mode: 'web-api' })).toEqual({ mode: 'web-api' });
		expect(() => parseModsBrowserRefreshRequest(ValidChannel.MODS_BROWSER_REFRESH, { mode: 'everything' })).toThrow('Invalid IPC payload');
		expect(() => parseModsBrowserRefreshRequest(ValidChannel.MODS_BROWSER_REFRESH, { extra: true, mode: 'web-api' })).toThrow(
			'Invalid IPC payload'
		);
		expect(() => parseModsBrowserRefreshRequest(ValidChannel.MODS_BROWSER_REFRESH, undefined)).toThrow('Invalid IPC payload');
	});

	it('passes the validated mode and Steamworks readiness to the refresh service', async () => {
		const services: ModsBrowserHandlerServices = {
			getCatalogue: vi
				.fn<ModsBrowserHandlerServices['getCatalogue']>()
				.mockReturnValue(Effect.succeed({ fetchedAt: 1, items: [], snapshotGeneratedAt: 'x', steamworksReady: true, warnings: [] })),
			refreshCatalogue: vi.fn<ModsBrowserHandlerServices['refreshCatalogue']>().mockReturnValue(
				Effect.succeed({
					catalogue: { fetchedAt: 1, items: [], snapshotGeneratedAt: 'x', steamworksReady: true, warnings: [] },
					message: 'done',
					mode: 'web-api',
					status: 'updated'
				})
			)
		};
		const handler = createRefreshModsBrowserCatalogueHandler(() => readyStatus, services);

		const result = await handler({}, { mode: 'web-api' });

		expect(result.status).toBe('updated');
		expect(services.refreshCatalogue).toHaveBeenCalledWith({ mode: 'web-api' }, true);
	});

	it('reports not-ready Steamworks to the catalogue service', async () => {
		const services: ModsBrowserHandlerServices = {
			getCatalogue: vi
				.fn<ModsBrowserHandlerServices['getCatalogue']>()
				.mockReturnValue(Effect.succeed({ fetchedAt: 1, items: [], snapshotGeneratedAt: 'x', steamworksReady: false, warnings: [] })),
			refreshCatalogue: vi.fn<ModsBrowserHandlerServices['refreshCatalogue']>().mockReturnValue(
				Effect.succeed({
					catalogue: { fetchedAt: 1, items: [], snapshotGeneratedAt: 'x', steamworksReady: false, warnings: [] },
					message: '',
					mode: 'steamworks',
					status: 'steamworks-unavailable'
				})
			)
		};
		const handler = createGetModsBrowserCatalogueHandler(() => notReadyStatus, services);

		await handler();

		expect(services.getCatalogue).toHaveBeenCalledWith(false);
	});
});
