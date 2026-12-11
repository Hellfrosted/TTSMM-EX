import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vite-plus/test';
import { registerAllIpcHandlers } from '../../main/ipc/register-handlers';
import MenuBuilder from '../../main/menu';
import { ModInventoryProgress } from '../../main/mod-inventory-progress';
import type { BlockLookupIndexProgressCallback, ElectronApi, ProgressChangeCallback } from '../../shared/electron-api';
import { LogLevel, ValidChannel } from '../../shared/ipc';
import { ipcInvokeChannels, ipcSendChannels, ipcSubscriptionChannels } from '../../shared/ipc-contract';
import { createTempDir } from './test-utils';

const electronMock = vi.hoisted(() => {
	const exposedApi: { current: ElectronApi | null } = { current: null };
	const ipcRenderer = {
		invoke: vi.fn<(channel: ValidChannel, ...args: unknown[]) => Promise<unknown>>(async () => null),
		on: vi.fn<(channel: ValidChannel, listener: (event: unknown, ...args: unknown[]) => void) => void>(),
		removeListener: vi.fn<(channel: ValidChannel, listener: (event: unknown, ...args: unknown[]) => void) => void>(),
		send: vi.fn<(channel: ValidChannel, ...args: unknown[]) => void>()
	};
	const logFunctions = {
		debug: vi.fn<(...args: unknown[]) => void>(),
		error: vi.fn<(...args: unknown[]) => void>(),
		info: vi.fn<(...args: unknown[]) => void>(),
		silly: vi.fn<(...args: unknown[]) => void>(),
		verbose: vi.fn<(...args: unknown[]) => void>(),
		warn: vi.fn<(...args: unknown[]) => void>()
	};

	return {
		app: {
			getPath: vi.fn<() => string>(() => '/test/userData')
		},
		contextBridge: {
			exposeInMainWorld: vi.fn<(key: string, api: ElectronApi) => void>((_key, api) => {
				exposedApi.current = api;
			})
		},
		exposedApi,
		ipcRenderer,
		logFunctions,
		shell: {
			openExternal: vi.fn<(url: string) => Promise<void>>(async () => undefined)
		}
	};
});

vi.mock('electron', () => electronMock);
vi.mock('electron-log', () => ({
	default: {
		...electronMock.logFunctions,
		functions: electronMock.logFunctions,
		transports: { console: {}, file: {} }
	}
}));

type CapturedIpcCallback = (event: unknown, ...args: unknown[]) => unknown;

const repoRoot = path.resolve(__dirname, '../../..');
const sourceExtensionSet = new Set(['.ts', '.tsx']);

function listSourceFiles(directoryPath: string): string[] {
	const entries = fs.readdirSync(directoryPath, { withFileTypes: true });
	const files: string[] = [];

	for (const entry of entries) {
		const entryPath = path.join(directoryPath, entry.name);
		if (entry.isDirectory()) {
			files.push(...listSourceFiles(entryPath));
			continue;
		}
		if (entry.isFile() && sourceExtensionSet.has(path.extname(entry.name))) {
			files.push(entryPath);
		}
	}

	return files;
}

function registerAllMainHandlers() {
	const handlers = new Map<string, CapturedIpcCallback>();
	const listeners = new Map<string, CapturedIpcCallback>();
	const ipcMain = {
		handle: (channel: string, handler: CapturedIpcCallback) => {
			handlers.set(channel, handler);
		},
		on: (channel: string, listener: CapturedIpcCallback) => {
			listeners.set(channel, listener);
		}
	};
	const userDataPathProvider = { getUserDataPath: () => createTempDir('ttsmm-ipc-contract-') };
	const mainWindowProvider = { getWebContents: () => null };
	const steamStatus = { inited: true, readiness: { kind: 'ready', retryable: false } } as const;

	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub ipcMain implements only handle/on, the surface the registrars call.
	registerAllIpcHandlers(ipcMain as never, {
		getSteamStatus: () => steamStatus,
		isDevelopment: true,
		mainWindowProvider,
		tryInitSteamworks: () => steamStatus,
		userDataPathProvider
	});

	return {
		handlers,
		listeners,
		handledChannels: new Set(handlers.keys()),
		listenerChannels: new Set(listeners.keys())
	};
}

async function loadPreloadApi(): Promise<ElectronApi> {
	await import('../../main/preload');
	const api = electronMock.exposedApi.current;
	if (!api) {
		throw new Error('preload did not expose the electron API');
	}
	return api;
}

describe('ipc contract', () => {
	it('registers every request and send-only contract channel in the main process', () => {
		const { handledChannels, listenerChannels } = registerAllMainHandlers();

		expect(Object.values(ipcInvokeChannels).toSorted()).toEqual(Array.from(handledChannels).toSorted());
		expect(Object.values(ipcSendChannels).toSorted()).toEqual(Array.from(listenerChannels).toSorted());
	});

	it('exhausts ValidChannel across the invoke, send, and subscription maps without duplicates', () => {
		const contractMaps = [ipcInvokeChannels, ipcSendChannels, ipcSubscriptionChannels];
		const union = contractMaps.flatMap((contractMap) => Object.values(contractMap));

		expect(new Set(union).size).toBe(union.length);
		expect([...union].toSorted()).toEqual(Object.values(ValidChannel).toSorted());
	});

	it('rejects an unexpected sender for every captured invoke handler', async () => {
		const { handlers } = registerAllMainHandlers();

		expect(handlers.size).toBe(Object.values(ipcInvokeChannels).length);
		for (const [channel, handler] of handlers) {
			const result = handler({ senderFrame: { url: 'https://example.com/index.html' } });
			if (!(result instanceof Promise)) throw new Error(`handler for ${channel} did not return a promise`);
			// oxlint-disable-next-line eslint/no-await-in-loop -- sequential per-channel checks keep each failure attributed to its channel.
			await expect(result).rejects.toThrow(`Rejected IPC sender for ${channel}`);
		}
	});

	it('sends every send-channel method over its contract channel in preload', async () => {
		const api = await loadPreloadApi();
		const { send } = electronMock.ipcRenderer;

		api.updateLogLevel(LogLevel.INFO);
		expect(send).toHaveBeenCalledWith(ipcSendChannels.updateLogLevel, LogLevel.INFO);

		api.openModBrowser(BigInt(42));
		expect(send).toHaveBeenCalledWith(ipcSendChannels.openModBrowser, BigInt(42));

		api.openModSteam(BigInt(42));
		expect(send).toHaveBeenCalledWith(ipcSendChannels.openModSteam, BigInt(42));

		api.openModContextMenu({ uid: 'workshop:42' });
		expect(send).toHaveBeenCalledWith(ipcSendChannels.openModContextMenu, { uid: 'workshop:42' });

		expect(new Set(send.mock.calls.map(([channel]) => channel))).toEqual(new Set(Object.values(ipcSendChannels)));
	});

	it('subscribes and unsubscribes every subscription method over its contract channel in preload', async () => {
		const api = await loadPreloadApi();
		const { on, removeListener } = electronMock.ipcRenderer;

		const progressCallback = vi.fn<ProgressChangeCallback>();
		const unsubscribeProgress = api.onProgressChange(progressCallback);
		expect(on).toHaveBeenCalledWith(ipcSubscriptionChannels.onProgressChange, expect.any(Function));

		const blockLookupProgressCallback = vi.fn<BlockLookupIndexProgressCallback>();
		const unsubscribeBlockLookupProgress = api.onBlockLookupIndexProgress(blockLookupProgressCallback);
		expect(on).toHaveBeenCalledWith(ipcSubscriptionChannels.onBlockLookupIndexProgress, expect.any(Function));

		const metadataCallback = vi.fn<(uid: string, update: { subscribed: boolean }) => void>();
		const unsubscribeMetadata = api.onModMetadataUpdate(metadataCallback);
		expect(on).toHaveBeenCalledWith(ipcSubscriptionChannels.onModMetadataUpdate, expect.any(Function));

		const refreshCallback = vi.fn<() => void>();
		const unsubscribeRefresh = api.onModRefreshRequested(refreshCallback);
		expect(on).toHaveBeenCalledWith(ipcSubscriptionChannels.onModRefreshRequested, expect.any(Function));

		const reloadCallback = vi.fn<() => void>();
		const unsubscribeReload = api.onReloadSteamworks(reloadCallback);
		expect(on).toHaveBeenCalledWith(ipcSubscriptionChannels.onReloadSteamworks, expect.any(Function));

		expect(new Set(on.mock.calls.map(([channel]) => channel))).toEqual(new Set(Object.values(ipcSubscriptionChannels)));

		// The registered listener forwards IPC payloads to the subscriber callback.
		const metadataListenerRegistration = on.mock.calls.find(([channel]) => channel === ipcSubscriptionChannels.onModMetadataUpdate);
		const metadataListener = metadataListenerRegistration?.[1];
		if (!metadataListener) {
			throw new Error('preload did not register a metadata update listener');
		}
		metadataListener(null, 'workshop:42', { subscribed: true });
		expect(metadataCallback).toHaveBeenCalledWith('workshop:42', { subscribed: true });

		const subscriptions: Array<{ channel: ValidChannel; unsubscribe: () => void }> = [
			{ channel: ipcSubscriptionChannels.onProgressChange, unsubscribe: unsubscribeProgress },
			{ channel: ipcSubscriptionChannels.onBlockLookupIndexProgress, unsubscribe: unsubscribeBlockLookupProgress },
			{ channel: ipcSubscriptionChannels.onModMetadataUpdate, unsubscribe: unsubscribeMetadata },
			{ channel: ipcSubscriptionChannels.onModRefreshRequested, unsubscribe: unsubscribeRefresh },
			{ channel: ipcSubscriptionChannels.onReloadSteamworks, unsubscribe: unsubscribeReload }
		];
		for (const { channel, unsubscribe } of subscriptions) {
			const registration = on.mock.calls.find(([registeredChannel]) => registeredChannel === channel);
			unsubscribe();
			expect(removeListener).toHaveBeenCalledWith(channel, registration?.[1]);
		}
	});

	it('produces every subscription channel from the main process', () => {
		const drivenChannels = new Set<string>();

		// Progress reporting drives the progress channel with its payload.
		const progressSend = vi.fn<(channel: string, ...args: unknown[]) => void>((channel) => {
			drivenChannels.add(channel);
		});
		new ModInventoryProgress({ send: progressSend }).finish();
		expect(progressSend).toHaveBeenCalledWith(ValidChannel.PROGRESS_CHANGE, expect.anything(), 1, 'Finished loading mods');

		// Menu clicks drive the refresh and Steamworks-reload channels.
		const menuSend = vi.fn<(channel: string, ...args: unknown[]) => void>((channel) => {
			drivenChannels.add(channel);
		});
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the menu template click handlers only call webContents.send on the stub window.
		const menuBuilder = new MenuBuilder({ webContents: { send: menuSend } } as never);
		const fileMenu = menuBuilder.buildDefaultTemplate().find((item) => item.label === '&File');
		const fileSubmenu = fileMenu?.submenu;
		if (!Array.isArray(fileSubmenu)) {
			throw new Error('expected the File menu to be a template submenu');
		}
		for (const label of ['Refresh mod information', 'Refresh Steamworks']) {
			const menuItem = fileSubmenu.find((item) => item.label === label);
			if (!menuItem?.click) {
				throw new Error(`expected a click handler for "${label}"`);
			}
			Reflect.apply(menuItem.click, undefined, []);
		}
		expect(menuSend).toHaveBeenCalledWith(ValidChannel.MOD_REFRESH_REQUESTED);
		expect(menuSend).toHaveBeenCalledWith(ValidChannel.RELOAD_STEAMWORKS);

		// The remaining subscription producers are asserted through real sends in
		// ModHandlers.test.ts (MOD_METADATA_UPDATE) and BlockLookupIpcHandlers.test.ts
		// (BLOCK_LOOKUP_INDEX_PROGRESS); naming them here keeps this inventory
		// exhaustive, so a new subscription channel fails until it is driven.
		const coveredElsewhere = new Set<string>([ValidChannel.MOD_METADATA_UPDATE, ValidChannel.BLOCK_LOOKUP_INDEX_PROGRESS]);
		expect(new Set(Object.values(ipcSubscriptionChannels))).toEqual(new Set([...drivenChannels, ...coveredElsewhere]));
	});

	it('allows window.electron access in the renderer only from Api.ts and runtime.ts', () => {
		const rendererRoot = path.join(repoRoot, 'src', 'renderer');
		const allowedFiles = new Set(['Api.ts', 'runtime.ts']);
		const violations: string[] = [];

		for (const filePath of listSourceFiles(rendererRoot)) {
			const relativePath = path.relative(rendererRoot, filePath).split(path.sep).join('/');
			if (allowedFiles.has(relativePath)) {
				continue;
			}
			if (/\bwindow\.electron\b/.test(fs.readFileSync(filePath, 'utf8'))) {
				violations.push(relativePath);
			}
		}

		expect(violations.toSorted()).toEqual([]);
	});
});
