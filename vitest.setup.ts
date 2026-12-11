/// <reference types="node" />
import '@testing-library/jest-dom/vitest';
import { TextDecoder, TextEncoder } from 'node:util';
import { beforeEach, vi } from 'vite-plus/test';
import type { AppConfig, ModCollection } from './src/model';
import { SessionMods } from './src/model';
import type { CollectionLifecycleResult } from './src/shared/collection-lifecycle';
import type { ElectronApi } from './src/shared/electron-api';
import type { SteamworksStatus } from './src/shared/ipc';

const electronLogMock = vi.hoisted(() => {
	// oxlint-disable-next-line unicorn/consistent-function-scoping -- quiet must live inside vi.hoisted: the hoisted factory runs before module-scope consts are initialized.
	const quiet = (..._args: unknown[]) => undefined;
	return {
		transports: {
			file: { level: 'debug' },
			console: { level: 'debug' }
		},
		functions: {
			info: quiet,
			debug: quiet,
			warn: quiet,
			error: quiet,
			silly: quiet,
			verbose: quiet
		},
		info: quiet,
		debug: quiet,
		warn: quiet,
		error: quiet,
		silly: quiet,
		verbose: quiet,
		processMessage: quiet,
		initialize: quiet
	};
});

vi.mock('electron-log', () => ({
	default: electronLogMock
}));

const noop = () => undefined;

function lifecycleSuccess(
	config: AppConfig,
	activeCollection: ModCollection,
	collections: ModCollection[] = [activeCollection]
): CollectionLifecycleResult {
	return {
		ok: true,
		activeCollection,
		collections,
		collectionNames: collections.map((collection) => collection.name),
		config: {
			...config,
			activeCollection: activeCollection.name
		}
	};
}

function steamworksReadyStatus(): SteamworksStatus {
	return {
		inited: true,
		readiness: {
			kind: 'ready',
			retryable: false
		}
	};
}

function createElectronMock() {
	return {
		platform: 'win32',
		uiSmokeMode: false,
		log: {
			info: noop,
			debug: noop,
			warn: noop,
			error: noop,
			silly: noop,
			verbose: noop
		},
		updateLogLevel: noop,
		getUserDataPath: vi.fn<ElectronApi['getUserDataPath']>(async () => ''),
		readConfig: vi.fn<ElectronApi['readConfig']>(async () => null),
		updateConfig: vi.fn<ElectronApi['updateConfig']>(async (config) => config),
		readCollection: vi.fn<ElectronApi['readCollection']>(async () => null),
		readCollectionsList: vi.fn<ElectronApi['readCollectionsList']>(async () => []),
		updateCollection: vi.fn<ElectronApi['updateCollection']>(async (request) => ({
			ok: true as const,
			collection: { name: request.collectionName, mods: [...request.mods] }
		})),
		createCollectionLifecycle: vi.fn<ElectronApi['createCollectionLifecycle']>(async (request) =>
			lifecycleSuccess(request.config, {
				name: request.name,
				mods: request.mods ?? []
			})
		),
		duplicateCollectionLifecycle: vi.fn<ElectronApi['duplicateCollectionLifecycle']>(async (request) =>
			lifecycleSuccess(request.config, {
				name: request.name,
				mods: request.dirtyCollection?.mods ?? []
			})
		),
		renameCollectionLifecycle: vi.fn<ElectronApi['renameCollectionLifecycle']>(async (request) =>
			lifecycleSuccess(request.config, {
				name: request.name,
				mods: request.dirtyCollection?.mods ?? []
			})
		),
		deleteCollectionLifecycle: vi.fn<ElectronApi['deleteCollectionLifecycle']>(async (request) =>
			lifecycleSuccess(request.config, {
				name: 'default',
				mods: []
			})
		),
		switchCollectionLifecycle: vi.fn<ElectronApi['switchCollectionLifecycle']>(async (request) =>
			lifecycleSuccess(request.config, {
				name: request.name,
				mods: []
			})
		),
		resolveStartupCollection: vi.fn<ElectronApi['resolveStartupCollection']>(async (request) => {
			const activeCollection: ModCollection = {
				name: request.config.activeCollection || 'default',
				mods: []
			};
			return lifecycleSuccess(request.config, activeCollection);
		}),
		pathExists: vi.fn<ElectronApi['pathExists']>(async () => true),
		discoverGameExecutable: vi.fn<ElectronApi['discoverGameExecutable']>(async () => null),
		selectPath: vi.fn<ElectronApi['selectPath']>(async () => null),
		readBlockLookupSettings: vi.fn<ElectronApi['readBlockLookupSettings']>(async () => ({
			workshopRoot: '',
			renderedPreviewsEnabled: false
		})),
		saveBlockLookupSettings: vi.fn<ElectronApi['saveBlockLookupSettings']>(async (settings) => settings),
		buildBlockLookupIndex: vi.fn<ElectronApi['buildBlockLookupIndex']>(async () => ({
			stats: {
				sources: 0,
				scanned: 0,
				skipped: 0,
				removed: 0,
				blocks: 0,
				updatedBlocks: 0,
				renderedPreviewsEnabled: false,
				renderedPreviews: 0,
				unavailablePreviews: 0,
				builtAt: new Date(0).toISOString()
			}
		})),
		searchBlockLookup: vi.fn<ElectronApi['searchBlockLookup']>(async () => ({
			rows: [],
			stats: null
		})),
		getBlockLookupStats: vi.fn<ElectronApi['getBlockLookupStats']>(async () => null),
		autoDetectBlockLookupWorkshopRoot: vi.fn<ElectronApi['autoDetectBlockLookupWorkshopRoot']>(async () => null),
		scanPopulationPool: vi.fn<ElectronApi['scanPopulationPool']>(async () => ({
			rows: [],
			pathStatuses: [],
			warnings: []
		})),
		disablePopulationEntry: vi.fn<ElectronApi['disablePopulationEntry']>(async () => ({
			rows: [],
			pathStatuses: [],
			warnings: [],
			operationStatus: ''
		})),
		restorePopulationEntry: vi.fn<ElectronApi['restorePopulationEntry']>(async () => ({
			rows: [],
			pathStatuses: [],
			warnings: [],
			operationStatus: ''
		})),
		addStablePopulationEntry: vi.fn<ElectronApi['addStablePopulationEntry']>(async () => ({
			rows: [],
			pathStatuses: [],
			warnings: [],
			operationStatus: ''
		})),
		createWorkshopPopulationRequest: vi.fn<ElectronApi['createWorkshopPopulationRequest']>(async () => ({
			rows: [],
			pathStatuses: [],
			warnings: []
		})),
		launchGame: vi.fn<ElectronApi['launchGame']>(async () => true),
		isGameRunning: vi.fn<ElectronApi['isGameRunning']>(async () => false),
		readModMetadata: vi.fn<ElectronApi['readModMetadata']>(async () => new SessionMods('', [])),
		fetchWorkshopDependencies: vi.fn<ElectronApi['fetchWorkshopDependencies']>(async () => ({ status: 'unknown' }) as const),
		getModsBrowserCatalogue: vi.fn<ElectronApi['getModsBrowserCatalogue']>(async () => ({
			fetchedAt: 0,
			items: [],
			snapshotGeneratedAt: '1970-01-01T00:00:00.000Z',
			steamworksReady: true,
			warnings: []
		})),
		refreshModsBrowserCatalogue: vi.fn<ElectronApi['refreshModsBrowserCatalogue']>(async (request) => ({
			catalogue: { fetchedAt: 0, items: [], snapshotGeneratedAt: '1970-01-01T00:00:00.000Z', steamworksReady: true, warnings: [] },
			message: '',
			mode: request.mode,
			status: 'updated' as const
		})),
		steamworksInited: vi.fn<ElectronApi['steamworksInited']>(async () => steamworksReadyStatus()),
		downloadMod: vi.fn<ElectronApi['downloadMod']>(async () => true),
		subscribeMod: vi.fn<ElectronApi['subscribeMod']>(async () => true),
		unsubscribeMod: vi.fn<ElectronApi['unsubscribeMod']>(async () => true),
		openModBrowser: noop,
		openModSteam: noop,
		openModContextMenu: noop,
		onProgressChange: vi.fn<ElectronApi['onProgressChange']>(() => noop),
		onBlockLookupIndexProgress: vi.fn<ElectronApi['onBlockLookupIndexProgress']>(() => noop),
		onModMetadataUpdate: vi.fn<ElectronApi['onModMetadataUpdate']>(() => noop),
		onModRefreshRequested: vi.fn<ElectronApi['onModRefreshRequested']>(() => noop),
		onReloadSteamworks: vi.fn<ElectronApi['onReloadSteamworks']>(() => noop)
	} satisfies ElectronApi;
}

Object.defineProperty(globalThis, 'TextEncoder', {
	value: TextEncoder,
	writable: true
});

Object.defineProperty(globalThis, 'TextDecoder', {
	value: TextDecoder,
	writable: true
});

if (typeof window !== 'undefined') {
	const originalGetComputedStyle = window.getComputedStyle.bind(window);

	Object.defineProperty(window, 'getComputedStyle', {
		value: (element: Element, pseudoElt?: string | null) =>
			originalGetComputedStyle(element, pseudoElt && pseudoElt.length > 0 ? null : (pseudoElt ?? null)),
		writable: true,
		configurable: true
	});

	Object.defineProperty(window, 'electron', {
		value: createElectronMock(),
		writable: true,
		configurable: true
	});

	Object.defineProperty(window, 'matchMedia', {
		value: vi.fn<typeof window.matchMedia>().mockImplementation((query: string) => ({
			matches: false,
			media: query,
			onchange: null,
			addListener: noop,
			removeListener: noop,
			addEventListener: noop,
			removeEventListener: noop,
			dispatchEvent: () => false
		})),
		writable: true,
		configurable: true
	});

	const ResizeObserverMock = vi.fn<(...args: ConstructorParameters<typeof ResizeObserver>) => ResizeObserver>(
		function ResizeObserverMock() {
			return {
				observe: vi.fn<ResizeObserver['observe']>(),
				unobserve: vi.fn<ResizeObserver['unobserve']>(),
				disconnect: vi.fn<ResizeObserver['disconnect']>()
			};
		}
	);

	Object.defineProperty(window, 'ResizeObserver', {
		value: ResizeObserverMock,
		writable: true,
		configurable: true
	});
	Object.defineProperty(globalThis, 'ResizeObserver', {
		value: ResizeObserverMock,
		writable: true,
		configurable: true
	});

	beforeEach(() => {
		Object.defineProperty(window, 'electron', {
			value: createElectronMock(),
			writable: true,
			configurable: true
		});
	});
}
