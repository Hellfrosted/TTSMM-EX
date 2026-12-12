import { Effect } from 'effect';
import type { MenuItemConstructorOptions } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import {
	createContextMenuTemplate,
	createDownloadModHandler,
	createFetchWorkshopDependenciesHandler,
	createReadModMetadataHandler,
	createSubscribeModHandler,
	registerModHandlers
} from '../../main/ipc/mod-handlers';
import { getModDetailsFromPath } from '../../main/mod-fetcher';
import { scanModInventoryProgram } from '../../main/mod-inventory-scan';
import Steamworks from '../../main/steamworks';
import { EResult, UGCItemState } from '../../main/steamworks/types';
import { runSteamworksAction } from '../../main/workshop-actions';
import { fetchWorkshopDependencySnapshot } from '../../main/workshop-dependencies';
import { ModData, ModType } from '../../model';
import { ValidChannel } from '../../shared/ipc';

vi.mock('../../main/mod-fetcher', async () => {
	const actual = await vi.importActual<typeof import('../../main/mod-fetcher')>('../../main/mod-fetcher');
	return {
		...actual,
		getModDetailsFromPath: vi.fn<typeof actual.getModDetailsFromPath>((potentialMod) => {
			if (!potentialMod.name) {
				potentialMod.name = 'BundleId';
			}
			potentialMod.id = 'BundleId';
			return Effect.succeed(potentialMod);
		})
	};
});

function createDeferred<T>() {
	let resolvePromise!: (value: T) => void;
	const promise = new Promise<T>((resolve) => {
		resolvePromise = resolve;
	});
	return { promise, resolve: resolvePromise };
}

function getSubmenuItems(item: MenuItemConstructorOptions | undefined): MenuItemConstructorOptions[] {
	if (!item || !Array.isArray(item.submenu)) {
		throw new Error('Expected menu item to have a submenu');
	}
	return item.submenu;
}

describe('mod handlers', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();
	});

	it('ends a Steamworks action when the native callback never arrives', async () => {
		vi.useFakeTimers();
		try {
			const result = Effect.runPromise(
				runSteamworksAction(undefined, 'failed', () => {}, { error: vi.fn<(...args: unknown[]) => void>() })
			);
			await vi.advanceTimersByTimeAsync(30_000);
			expect(await result).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});

	it('reconciles a subscribe that succeeds after the action timeout', async () => {
		vi.useFakeTimers();
		let finish: ((result: EResult) => void) | undefined;
		try {
			const onLateSuccess = vi.fn<(workshopID: bigint) => void>();
			const steamworks = {
				ugcSubscribe: vi.fn<(workshopID: bigint, success: (result: EResult) => void) => void>((_workshopID, success) => {
					finish = success;
				})
			};
			// fallow-ignore-next-line added-suppression
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub Steamworks exposes only the ugcSubscribe surface exercised here.
			const handler = createSubscribeModHandler(steamworks as never, undefined, onLateSuccess);
			const result = handler({}, 42n);
			await vi.advanceTimersByTimeAsync(30_000);
			expect(await result).toBe(false);
			expect(onLateSuccess).not.toHaveBeenCalled();

			finish?.(EResult.k_EResultOK);
			await vi.advanceTimersByTimeAsync(0);
			expect(onLateSuccess).toHaveBeenCalledWith(42n);
		} finally {
			finish?.(EResult.k_EResultOK);
			vi.useRealTimers();
		}
	});

	it('blocks conflicting retries after timeout until the native callback arrives', async () => {
		vi.useFakeTimers();
		let complete: ((result: EResult) => void) | undefined;
		try {
			const start = vi.fn<(success: (result: EResult) => void) => void>((success) => {
				complete = success;
			});
			const logger = { error: vi.fn<(...args: unknown[]) => void>() };
			const first = Effect.runPromise(runSteamworksAction(undefined, 'failed', start, logger, 'test-item'));
			await vi.advanceTimersByTimeAsync(30_000);
			expect(await first).toBe(false);
			expect(await Effect.runPromise(runSteamworksAction(undefined, 'failed', start, logger, 'test-item'))).toBe(false);
			expect(start).toHaveBeenCalledTimes(1);
			complete?.(EResult.k_EResultOK);
			const next = Effect.runPromise(runSteamworksAction(undefined, 'failed', start, logger, 'test-item'));
			complete?.(EResult.k_EResultOK);
			expect(await next).toBe(true);

			// If the native callback never arrives, the slot frees after a second timeout.
			const lingering = Effect.runPromise(runSteamworksAction(undefined, 'failed', start, logger, 'test-item'));
			await vi.advanceTimersByTimeAsync(30_000);
			expect(await lingering).toBe(false);
			expect(await Effect.runPromise(runSteamworksAction(undefined, 'failed', start, logger, 'test-item'))).toBe(false);
			expect(start).toHaveBeenCalledTimes(3);
			await vi.advanceTimersByTimeAsync(30_000);
			const afterGrace = Effect.runPromise(runSteamworksAction(undefined, 'failed', start, logger, 'test-item'));
			expect(start).toHaveBeenCalledTimes(4);
			complete?.(EResult.k_EResultOK);
			expect(await afterGrace).toBe(true);
		} finally {
			complete?.(EResult.k_EResultOK);
			vi.useRealTimers();
		}
	});

	it('downloads mods through ugcDownloadItem', async () => {
		const steamworks = {
			ugcDownloadItem: vi.fn<(workshopID: bigint, success: (result: EResult) => void) => void>((workshopID, success) => {
				expect(workshopID).toBe(BigInt(42));
				success(EResult.k_EResultOK);
			}),
			ugcUnsubscribe: vi.fn<(workshopID: bigint, success: (result: EResult) => void) => void>()
		};

		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub Steamworks exposes only the ugcDownloadItem/ugcUnsubscribe surface exercised here.
		const result = await createDownloadModHandler(steamworks as never)({}, BigInt(42));

		expect(result).toBe(true);
		expect(steamworks.ugcDownloadItem).toHaveBeenCalledTimes(1);
		expect(steamworks.ugcUnsubscribe).not.toHaveBeenCalled();
	});

	it('rejects registered Steam actions from unexpected IPC senders before native calls', async () => {
		const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
		const ipcMain = {
			handle: vi.fn<(channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => void>((channel, handler) => {
				handlers.set(channel, handler);
			}),
			on: vi.fn<(channel: string, listener: (event: unknown, ...args: unknown[]) => void) => void>()
		};
		const readyStatus = { inited: true, readiness: { kind: 'ready', retryable: false } } as const;
		const tryInitSteamworks = vi.fn<() => typeof readyStatus>(() => readyStatus);

		registerModHandlers(
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub ipcMain implements only handle/on, the surface registerModHandlers calls.
			ipcMain as never,
			{
				getWebContents: () => null
			},
			() => readyStatus,
			tryInitSteamworks
		);

		const handler = handlers.get(ValidChannel.DOWNLOAD_MOD);
		if (!handler) {
			throw new Error(`Missing handler for ${ValidChannel.DOWNLOAD_MOD}`);
		}

		await expect(
			handler(
				{
					senderFrame: {
						url: 'https://example.com/index.html'
					}
				},
				BigInt(42)
			)
		).rejects.toThrow('Rejected IPC sender for download-mod');
		expect(tryInitSteamworks).not.toHaveBeenCalled();
	});

	it('rejects malformed download payloads before calling Steamworks', async () => {
		const steamworks = {
			ugcDownloadItem: vi.fn<(workshopID: bigint, success: (result: EResult) => void) => void>()
		};

		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub Steamworks plus malformed workshopID string payload for the rejection test.
		await expect(createDownloadModHandler(steamworks as never)({}, '42' as never)).rejects.toThrow(
			`Invalid IPC payload for ${ValidChannel.DOWNLOAD_MOD}`
		);

		expect(steamworks.ugcDownloadItem).not.toHaveBeenCalled();
	});

	it('returns false when a Steam action throws synchronously', async () => {
		const steamworks = {
			ugcSubscribe: vi.fn<(workshopID: bigint, success: (result: EResult) => void) => void>(() => {
				throw new Error('native module unavailable');
			})
		};

		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub Steamworks exposes only ugcSubscribe, the surface exercised here.
		const result = await createSubscribeModHandler(steamworks as never)({}, BigInt(42));

		expect(result).toBe(false);
		expect(steamworks.ugcSubscribe).toHaveBeenCalledTimes(1);
	});

	it('publishes workshop dependency lookups as metadata updates', async () => {
		const send = vi.fn<(channel: string, ...args: unknown[]) => void>();
		const mainWindowProvider = {
			getWebContents: () => ({ send })
		};
		const dependencyLookup = vi.fn<typeof fetchWorkshopDependencySnapshot>(() =>
			Effect.succeed({
				status: 'updated' as const,
				snapshot: {
					steamDependencies: [BigInt(11)],
					steamDependencyNames: {
						'11': 'Harmony (2.2.2)'
					},
					steamDependenciesFetchedAt: 1777777777777
				}
			})
		);

		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub provider returns only send; a full WebContents cannot be constructed in tests.
		const result = await createFetchWorkshopDependenciesHandler(mainWindowProvider as never, dependencyLookup)({}, BigInt(10));

		expect(result).toEqual({ status: 'updated' });
		expect(dependencyLookup).toHaveBeenCalledWith(BigInt(10));
		expect(send).toHaveBeenCalledWith(ValidChannel.MOD_METADATA_UPDATE, 'workshop:10', {
			steamDependencies: [BigInt(11)],
			steamDependencyNames: {
				'11': 'Harmony (2.2.2)'
			},
			steamDependenciesFetchedAt: 1777777777777
		});
	});

	it('publishes unknown workshop dependency lookups as timestamp-only metadata updates', async () => {
		const send =
			vi.fn<
				(
					channel: string,
					uid: string,
					payload: { steamDependencies?: unknown; steamDependencyNames?: unknown; steamDependenciesFetchedAt?: unknown }
				) => void
			>();
		const mainWindowProvider = {
			getWebContents: () => ({ send })
		};
		const dependencyLookup = vi.fn<typeof fetchWorkshopDependencySnapshot>(() =>
			Effect.succeed({ status: 'unknown' as const, checkedAt: 1777777777777 })
		);

		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub provider returns only send; a full WebContents cannot be constructed in tests.
		const result = await createFetchWorkshopDependenciesHandler(mainWindowProvider as never, dependencyLookup)({}, BigInt(10));

		expect(result).toEqual({ status: 'unknown' });
		expect(send).toHaveBeenCalledOnce();
		expect(send.mock.calls[0]).toEqual([ValidChannel.MOD_METADATA_UPDATE, 'workshop:10', expect.any(Object)]);
		const payload = send.mock.calls[0]?.[2];
		expect(payload.steamDependencies).toBeUndefined();
		expect(payload.steamDependencyNames).toBeUndefined();
		expect(payload.steamDependenciesFetchedAt).toBe(1777777777777);
	});

	it('does not publish metadata updates when workshop dependency lookups fail', async () => {
		const send = vi.fn<(channel: string, ...args: unknown[]) => void>();
		const mainWindowProvider = {
			getWebContents: () => ({ send })
		};
		const dependencyLookup = vi.fn<typeof fetchWorkshopDependencySnapshot>(() => Effect.succeed({ status: 'failed' as const }));

		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub provider returns only send; a full WebContents cannot be constructed in tests.
		const result = await createFetchWorkshopDependenciesHandler(mainWindowProvider as never, dependencyLookup)({}, BigInt(10));

		expect(result).toEqual({ status: 'failed' });
		expect(send).not.toHaveBeenCalled();
	});

	it('rejects malformed workshop dependency payloads before lookup', async () => {
		const mainWindowProvider = {
			getWebContents: vi.fn<() => null>()
		};
		const dependencyLookup = vi.fn<typeof fetchWorkshopDependencySnapshot>();

		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub provider returns only send; a full WebContents cannot be constructed in tests.
		await expect(createFetchWorkshopDependenciesHandler(mainWindowProvider as never, dependencyLookup)({}, BigInt(0))).rejects.toThrow(
			`Invalid IPC payload for ${ValidChannel.FETCH_WORKSHOP_DEPENDENCIES}`
		);

		expect(dependencyLookup).not.toHaveBeenCalled();
		expect(mainWindowProvider.getWebContents).not.toHaveBeenCalled();
	});

	it('nests workshop subscription actions under the Steam Subscription submenu', () => {
		const mainWindowProvider = {
			getWebContents: () => null
		};

		const subscribedTemplate = createContextMenuTemplate(
			{
				uid: 'workshop:42',
				type: ModType.WORKSHOP,
				workshopID: BigInt(42),
				id: 'HumanReadableModId',
				name: 'Steam Title',
				subscribed: true
			},
			mainWindowProvider
		);
		const unsubscribedTemplate = createContextMenuTemplate(
			{
				uid: 'workshop:43',
				type: ModType.WORKSHOP,
				workshopID: BigInt(43),
				id: 'OtherModId',
				name: 'Other Steam Title',
				subscribed: false
			},
			mainWindowProvider
		);

		expect(subscribedTemplate.find((item) => item.label === 'Unsubscribe')).toBeUndefined();
		expect(unsubscribedTemplate.find((item) => item.label === 'Subscribe')).toBeUndefined();

		const subscribedItems = getSubmenuItems(subscribedTemplate.find((item) => item.label === 'Steam Subscription'));
		const unsubscribedItems = getSubmenuItems(unsubscribedTemplate.find((item) => item.label === 'Steam Subscription'));

		expect(subscribedItems.map((item) => item.label)).toEqual(['Unsubscribe']);
		expect(unsubscribedItems.map((item) => item.label)).toEqual(['Subscribe']);
	});

	it('unsubscribes from the nested Steam Subscription action', async () => {
		const send = vi.fn<(channel: string, ...args: unknown[]) => void>();
		const mainWindowProvider = {
			getWebContents: () => ({ send })
		};
		const ugcUnsubscribe = vi.spyOn(Steamworks, 'ugcUnsubscribe').mockImplementation((_workshopID, success) => {
			success(EResult.k_EResultOK);
			return true;
		});
		vi.spyOn(Steamworks, 'ugcGetItemState').mockReturnValue(UGCItemState.None);
		vi.spyOn(Steamworks, 'ugcGetItemInstallInfo').mockReturnValue(undefined);

		const template = createContextMenuTemplate(
			{
				uid: 'workshop:42',
				type: ModType.WORKSHOP,
				workshopID: BigInt(42),
				id: 'HumanReadableModId',
				name: 'Steam Title',
				subscribed: true
			},
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub provider returns only send; a full WebContents cannot be constructed in tests.
			mainWindowProvider as never
		);

		const subscriptionItems = getSubmenuItems(template.find((item) => item.label === 'Steam Subscription'));
		const unsubscribeAction = subscriptionItems.find((item) => item.label === 'Unsubscribe');
		expect(unsubscribeAction?.click).toBeTypeOf('function');

		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- menu click handler ignores its Electron menu/window/event arguments.
		unsubscribeAction?.click?.({} as never, {} as never, {});
		await new Promise((resolve) => {
			setTimeout(resolve, 0);
		});

		expect(ugcUnsubscribe).toHaveBeenCalledWith(BigInt(42), expect.any(Function), expect.any(Function));
		expect(send).toHaveBeenCalledWith(ValidChannel.MOD_METADATA_UPDATE, 'workshop:42', {
			subscribed: false
		});
	});

	it('updates subscription state when a timed-out context-menu action succeeds later', async () => {
		vi.useFakeTimers();
		let finish: ((result: EResult) => void) | undefined;
		try {
			vi.spyOn(Steamworks, 'ugcSubscribe').mockImplementation((_id, success) => {
				finish = success;
			});
			vi.spyOn(Steamworks, 'ugcGetItemState').mockReturnValue(UGCItemState.Subscribed);
			vi.spyOn(Steamworks, 'ugcGetItemInstallInfo').mockReturnValue(undefined);
			const send = vi.fn<(channel: string, ...args: unknown[]) => void>();
			const template = createContextMenuTemplate(
				{
					uid: 'workshop:125',
					type: ModType.WORKSHOP,
					workshopID: 125n,
					id: 'test',
					name: 'Test',
					subscribed: false
				},
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub provider returns only send; a full WebContents cannot be constructed in tests.
				{ getWebContents: () => ({ send }) as never }
			);
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- menu click handler ignores its Electron menu/window/event arguments.
			getSubmenuItems(template.find((item) => item.label === 'Steam Subscription'))[0].click?.({} as never, {} as never, {});
			await vi.advanceTimersByTimeAsync(30_000);
			expect(send).not.toHaveBeenCalled();
			finish?.(EResult.k_EResultOK);
			await vi.advanceTimersByTimeAsync(0);
			expect(send).toHaveBeenCalledWith(ValidChannel.MOD_METADATA_UPDATE, 'workshop:125', {
				subscribed: true
			});
		} finally {
			finish?.(EResult.k_EResultOK);
			vi.useRealTimers();
		}
	});

	it('keeps the action guarded until late-success reconciliation finishes', async () => {
		vi.useFakeTimers();
		let finish: ((result: EResult) => void) | undefined;
		let finishRefresh: (() => void) | undefined;
		try {
			const start = vi.fn<(success: (result: EResult) => void) => void>((success) => {
				finish = success;
			});
			const reconcile = vi.fn<() => Promise<void>>(
				() =>
					new Promise<void>((resolve) => {
						finishRefresh = resolve;
					})
			);
			const first = Effect.runPromise(
				runSteamworksAction(
					undefined,
					'failed',
					start,
					{ error: vi.fn<(...args: unknown[]) => void>() },
					'reconcile-test',
					30_000,
					reconcile
				)
			);
			await vi.advanceTimersByTimeAsync(30_000);
			expect(await first).toBe(false);
			finish?.(EResult.k_EResultOK);
			await vi.advanceTimersByTimeAsync(0);
			expect(reconcile).toHaveBeenCalledOnce();
			expect(
				await Effect.runPromise(
					runSteamworksAction(undefined, 'failed', start, { error: vi.fn<(...args: unknown[]) => void>() }, 'reconcile-test')
				)
			).toBe(false);
			expect(start).toHaveBeenCalledTimes(1);
			finishRefresh?.();
			await vi.advanceTimersByTimeAsync(0);
			const next = Effect.runPromise(
				runSteamworksAction(undefined, 'failed', start, { error: vi.fn<(...args: unknown[]) => void>() }, 'reconcile-test')
			);
			finish?.(EResult.k_EResultOK);
			expect(await next).toBe(true);
		} finally {
			finishRefresh?.();
			finish?.(EResult.k_EResultOK);
			vi.useRealTimers();
		}
	});

	it('blocks context-menu actions while a timed-out IPC action remains pending', async () => {
		vi.useFakeTimers();
		let finish: ((result: EResult) => void) | undefined;
		try {
			vi.spyOn(Steamworks, 'ugcDownloadItem').mockImplementation((_id, success) => {
				finish = success;
			});
			const subscribe = vi.spyOn(Steamworks, 'ugcSubscribe').mockImplementation(() => {});
			const pending = createDownloadModHandler(Steamworks)(undefined, 42n);
			await vi.advanceTimersByTimeAsync(30 * 60_000);
			expect(await pending).toBe(false);
			const template = createContextMenuTemplate(
				{
					uid: 'workshop:42',
					type: ModType.WORKSHOP,
					workshopID: 42n,
					id: 'test',
					name: 'Test',
					subscribed: false
				},
				{ getWebContents: () => null }
			);
			const action = getSubmenuItems(template.find((item) => item.label === 'Steam Subscription'))[0];
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- menu click handler ignores its Electron menu/window/event arguments.
			action.click?.({} as never, {} as never, {});
			await vi.advanceTimersByTimeAsync(0);
			expect(subscribe).not.toHaveBeenCalled();
		} finally {
			finish?.(EResult.k_EResultOK);
			vi.useRealTimers();
		}
	});

	it('allows a download to complete after the short action timeout', async () => {
		vi.useFakeTimers();
		try {
			let finish!: (result: EResult) => void;
			const steamworks = {
				ugcDownloadItem: vi.fn<(_id: bigint, success: (result: EResult) => void) => void>((_id, success) => {
					finish = success;
				})
			};
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub Steamworks exposes only the ugcDownloadItem/ugcUnsubscribe surface exercised here.
			const result = createDownloadModHandler(steamworks as never)(undefined, 123n);
			await vi.advanceTimersByTimeAsync(31_000);
			finish(EResult.k_EResultOK);
			expect(await result).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it('allows a context-menu update to complete after the short action timeout', async () => {
		vi.useFakeTimers();
		try {
			let finish!: (result: EResult) => void;
			vi.spyOn(Steamworks, 'ugcDownloadItem').mockImplementation((_id, success) => {
				finish = success;
			});
			vi.spyOn(Steamworks, 'ugcGetItemState').mockReturnValue(UGCItemState.None);
			vi.spyOn(Steamworks, 'ugcGetItemInstallInfo').mockReturnValue(undefined);
			const send = vi.fn<(channel: string, ...args: unknown[]) => void>();
			const template = createContextMenuTemplate(
				{
					uid: 'workshop:124',
					type: ModType.WORKSHOP,
					workshopID: 124n,
					id: 'test',
					name: 'Test',
					needsUpdate: true
				},
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub provider returns only send; a full WebContents cannot be constructed in tests.
				{ getWebContents: () => ({ send }) as never }
			);
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- menu click handler ignores its Electron menu/window/event arguments.
			template.find((item) => item.label === 'Update')?.click?.({} as never, {} as never, {});
			await vi.advanceTimersByTimeAsync(31_000);
			finish(EResult.k_EResultOK);
			await vi.advanceTimersByTimeAsync(0);
			expect(send).toHaveBeenLastCalledWith(
				ValidChannel.MOD_METADATA_UPDATE,
				'workshop:124',
				expect.objectContaining({
					id: 'test',
					name: 'Test',
					subscribed: false,
					installed: false,
					needsUpdate: false
				})
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it('rejects mod metadata requests when scanning mods fails', async () => {
		const scanInventory = vi.fn<typeof scanModInventoryProgram>(() => Effect.fail(new Error('scan failed')));

		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- event stub carries only an empty sender; the handler validates payloads before sender use.
		await expect(createReadModMetadataHandler(scanInventory)({ sender: {} as never }, 'C:\\mods', [])).rejects.toThrow('scan failed');
	});

	it('rejects malformed mod metadata payloads before scanning inventory', async () => {
		const scanInventory = vi.fn<typeof scanModInventoryProgram>();

		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- event stub plus malformed mod-list string payload for the rejection test.
		await expect(createReadModMetadataHandler(scanInventory)({ sender: {} as never }, 'C:\\mods', 'workshop:42' as never)).rejects.toThrow(
			`Invalid IPC payload for ${ValidChannel.READ_MOD_METADATA}`
		);

		expect(scanInventory).not.toHaveBeenCalled();
	});

	it('scans mod metadata after validating metadata requests', async () => {
		const scanInventory = vi.fn<typeof scanModInventoryProgram>(() => Effect.succeed([]));

		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- event stub carries only an empty sender; the handler validates payloads before sender use.
		await createReadModMetadataHandler(scanInventory)({ sender: {} as never }, 'C:\\mods', [
			'workshop:42',
			'local:BundleId',
			'workshop:not-a-number'
		]);

		expect(scanInventory).toHaveBeenCalledTimes(1);
		expect(scanInventory).toHaveBeenCalledWith(expect.objectContaining({ knownWorkshopMods: [42n], localPath: 'C:\\mods' }));
	});

	it('does not replace context-menu records from an older scan finishing last', async () => {
		const firstScan = createDeferred<ModData[]>();
		const secondScan = createDeferred<ModData[]>();
		const scanInventory = vi
			.fn<typeof scanModInventoryProgram>()
			.mockImplementationOnce(() => Effect.promise(() => firstScan.promise))
			.mockImplementationOnce(() => Effect.promise(() => secondScan.promise));
		const replace = vi.fn<(mods: Iterable<ModData>) => void>();
		const handler = createReadModMetadataHandler(scanInventory, {
			get: () => undefined,
			replace
		});
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- event stub carries only an empty sender; the handler passes it through to the scan.
		const event = { sender: {} as never };
		const firstMods: ModData[] = [{ uid: 'workshop:1', id: 'First', type: ModType.WORKSHOP, workshopID: 1n }];
		const secondMods: ModData[] = [{ uid: 'workshop:2', id: 'Second', type: ModType.WORKSHOP, workshopID: 2n }];

		const first = handler(event, 'C:\\mods', []);
		const second = handler(event, 'C:\\mods', []);
		secondScan.resolve(secondMods);
		await second;
		expect(replace).toHaveBeenCalledTimes(1);
		expect(replace).toHaveBeenCalledWith(secondMods);

		firstScan.resolve(firstMods);
		await first;
		expect(replace).toHaveBeenCalledTimes(1);
	});

	it('preserves Steam metadata when refreshing workshop state from the context menu', async () => {
		const send = vi.fn<(channel: string, ...args: unknown[]) => void>();
		const mainWindowProvider = {
			getWebContents: () => ({ send })
		};

		vi.spyOn(Steamworks, 'ugcDownloadItem').mockImplementation((_workshopID, success) => {
			success(EResult.k_EResultOK);
			return true;
		});
		vi.spyOn(Steamworks, 'ugcGetItemState').mockReturnValue(UGCItemState.Subscribed | UGCItemState.Installed);
		vi.spyOn(Steamworks, 'ugcGetItemInstallInfo').mockReturnValue({
			folder: 'C:\\mods\\42',
			sizeOnDisk: '2048',
			timestamp: 1710000000
		});

		const template = createContextMenuTemplate(
			{
				uid: 'workshop:42',
				type: ModType.WORKSHOP,
				workshopID: BigInt(42),
				id: 'HumanReadableModId',
				name: 'Steam Title',
				description: 'Workshop description',
				tags: ['Mods', 'Blocks'],
				authors: ['Author'],
				subscribed: true,
				installed: true,
				needsUpdate: true
			},
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub provider returns only send; a full WebContents cannot be constructed in tests.
			mainWindowProvider as never
		);

		const updateAction = template.find((item) => item.label === 'Update');
		expect(updateAction?.click).toBeTypeOf('function');

		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- menu click handler ignores its Electron menu/window/event arguments.
		updateAction?.click?.({} as never, {} as never, {});
		await new Promise((resolve) => {
			setTimeout(resolve, 0);
		});

		expect(vi.mocked(getModDetailsFromPath)).toHaveBeenCalledWith(
			expect.objectContaining({
				name: 'Steam Title',
				description: 'Workshop description',
				tags: ['Mods', 'Blocks'],
				authors: ['Author'],
				subscribed: true
			}),
			'C:\\mods\\42',
			ModType.WORKSHOP
		);
		expect(send).toHaveBeenLastCalledWith(
			ValidChannel.MOD_METADATA_UPDATE,
			'workshop:42',
			expect.objectContaining({
				name: 'Steam Title',
				id: 'BundleId',
				subscribed: true,
				installed: true,
				path: 'C:\\mods\\42'
			})
		);
	});

	it('publishes the best available workshop metadata when refresh parsing fails', async () => {
		const send = vi.fn<(channel: string, ...args: unknown[]) => void>();
		const mainWindowProvider = {
			getWebContents: () => ({ send })
		};

		vi.mocked(getModDetailsFromPath).mockReturnValueOnce(Effect.fail(new Error('bad metadata')));
		vi.spyOn(Steamworks, 'ugcDownloadItem').mockImplementation((_workshopID, success) => {
			success(EResult.k_EResultOK);
			return true;
		});
		vi.spyOn(Steamworks, 'ugcGetItemState').mockReturnValue(UGCItemState.Subscribed | UGCItemState.Installed);
		vi.spyOn(Steamworks, 'ugcGetItemInstallInfo').mockReturnValue({
			folder: 'C:\\mods\\42',
			sizeOnDisk: '2048',
			timestamp: 1710000000
		});

		const template = createContextMenuTemplate(
			{
				uid: 'workshop:42',
				type: ModType.WORKSHOP,
				workshopID: BigInt(42),
				id: 'HumanReadableModId',
				name: 'Steam Title',
				description: 'Workshop description',
				tags: ['Mods', 'Blocks'],
				authors: ['Author'],
				subscribed: true,
				installed: true,
				needsUpdate: true
			},
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub provider returns only send; a full WebContents cannot be constructed in tests.
			mainWindowProvider as never
		);

		const updateAction = template.find((item) => item.label === 'Update');
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- menu click handler ignores its Electron menu/window/event arguments.
		updateAction?.click?.({} as never, {} as never, {});
		await new Promise((resolve) => {
			setTimeout(resolve, 0);
		});

		expect(send).toHaveBeenLastCalledWith(
			ValidChannel.MOD_METADATA_UPDATE,
			'workshop:42',
			expect.objectContaining({
				name: 'Steam Title',
				description: 'Workshop description',
				tags: ['Mods', 'Blocks'],
				authors: ['Author'],
				subscribed: true,
				installed: true,
				path: 'C:\\mods\\42'
			})
		);
	});
});
