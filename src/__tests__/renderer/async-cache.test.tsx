import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { type AppConfig, ModType } from '../../model';
import { DEFAULT_CONFIG } from '../../renderer/Constants';
import type { ElectronApi } from '../../shared/electron-api';

declare global {
	interface Window {
		electron: ElectronApi;
	}
}

type ModelModule = typeof import('../../model');
type BlockLookupCacheModule = typeof import('../../renderer/block-lookup-cache');
type CacheMutationModule = typeof import('../../renderer/cache-mutation');
type CollectionCacheModule = typeof import('../../renderer/collection-cache');
type ConfigCacheModule = typeof import('../../renderer/config-cache');
type GameStatusCacheModule = typeof import('../../renderer/game-status-cache');
type ModMetadataCacheModule = typeof import('../../renderer/mod-metadata-cache');
type ConfigWriteModule = typeof import('../../renderer/util/config-write');

// Fresh module graph per test: every cache ref starts empty without
// test-only setters on the prod cache modules.
let SessionMods!: ModelModule['SessionMods'];
let fetchBlockLookupBootstrap!: BlockLookupCacheModule['fetchBlockLookupBootstrap'];
let fetchBlockLookupSearch!: BlockLookupCacheModule['fetchBlockLookupSearch'];
let getBlockLookupBootstrapCacheData!: BlockLookupCacheModule['getBlockLookupBootstrapCacheData'];
let invalidateBlockLookupSearchQueries!: BlockLookupCacheModule['invalidateBlockLookupSearchQueries'];
let setBlockLookupBootstrapQueryData!: BlockLookupCacheModule['setBlockLookupBootstrapQueryData'];
let useBuildBlockLookupIndexMutation!: BlockLookupCacheModule['useBuildBlockLookupIndexMutation'];
let useCacheMutation!: CacheMutationModule['useCacheMutation'];
let applyAuthoritativeCollectionStateToCache!: CollectionCacheModule['applyAuthoritativeCollectionStateToCache'];
let applyCollectionLifecycleResultToCache!: CollectionCacheModule['applyCollectionLifecycleResultToCache'];
let readCollectionCache!: CollectionCacheModule['readCollectionCache'];
let readCollectionsListCache!: CollectionCacheModule['readCollectionsListCache'];
let useCollectionCacheValue!: CollectionCacheModule['useCollectionCacheValue'];
let useCollectionsListCacheValue!: CollectionCacheModule['useCollectionsListCacheValue'];
let useUpdateCollectionMutation!: CollectionCacheModule['useUpdateCollectionMutation'];
let readConfigCache!: ConfigCacheModule['readConfigCache'];
let useConfigCacheValue!: ConfigCacheModule['useConfigCacheValue'];
let useWriteConfigMutation!: ConfigCacheModule['useWriteConfigMutation'];
let readGameRunningCache!: GameStatusCacheModule['readGameRunningCache'];
let createModMetadataScanRequest!: ModMetadataCacheModule['createModMetadataScanRequest'];
let readModMetadataCache!: ModMetadataCacheModule['readModMetadataCache'];
let persistConfigChange!: ConfigWriteModule['persistConfigChange'];
let writeConfig!: ConfigWriteModule['writeConfig'];

describe('renderer async cache', () => {
	beforeEach(async () => {
		vi.resetModules();
		const [
			modelModule,
			blockLookupModule,
			cacheMutationModule,
			collectionModule,
			configModule,
			gameStatusModule,
			modMetadataModule,
			configWriteModule
		] = await Promise.all([
			import('../../model'),
			import('../../renderer/block-lookup-cache'),
			import('../../renderer/cache-mutation'),
			import('../../renderer/collection-cache'),
			import('../../renderer/config-cache'),
			import('../../renderer/game-status-cache'),
			import('../../renderer/mod-metadata-cache'),
			import('../../renderer/util/config-write')
		]);
		SessionMods = modelModule.SessionMods;
		fetchBlockLookupBootstrap = blockLookupModule.fetchBlockLookupBootstrap;
		fetchBlockLookupSearch = blockLookupModule.fetchBlockLookupSearch;
		getBlockLookupBootstrapCacheData = blockLookupModule.getBlockLookupBootstrapCacheData;
		invalidateBlockLookupSearchQueries = blockLookupModule.invalidateBlockLookupSearchQueries;
		setBlockLookupBootstrapQueryData = blockLookupModule.setBlockLookupBootstrapQueryData;
		useBuildBlockLookupIndexMutation = blockLookupModule.useBuildBlockLookupIndexMutation;
		useCacheMutation = cacheMutationModule.useCacheMutation;
		applyAuthoritativeCollectionStateToCache = collectionModule.applyAuthoritativeCollectionStateToCache;
		applyCollectionLifecycleResultToCache = collectionModule.applyCollectionLifecycleResultToCache;
		readCollectionCache = collectionModule.readCollectionCache;
		readCollectionsListCache = collectionModule.readCollectionsListCache;
		useCollectionCacheValue = collectionModule.useCollectionCacheValue;
		useCollectionsListCacheValue = collectionModule.useCollectionsListCacheValue;
		useUpdateCollectionMutation = collectionModule.useUpdateCollectionMutation;
		readConfigCache = configModule.readConfigCache;
		useConfigCacheValue = configModule.useConfigCacheValue;
		useWriteConfigMutation = configModule.useWriteConfigMutation;
		readGameRunningCache = gameStatusModule.readGameRunningCache;
		createModMetadataScanRequest = modMetadataModule.createModMetadataScanRequest;
		readModMetadataCache = modMetadataModule.readModMetadataCache;
		persistConfigChange = configWriteModule.persistConfigChange;
		writeConfig = configWriteModule.writeConfig;
	});

	it('builds stable mod metadata scan requests from collections and overrides', () => {
		const allCollections = new Map([
			['default', { name: 'default', mods: ['local:zeta', 'workshop:one'] }],
			['secondary', { name: 'secondary', mods: ['local:alpha', 'local:zeta'] }]
		]);
		const userOverrides = new Map([
			['local:zeta', { id: 'ZetaOverride', tags: ['utility', 'alpha'] }],
			['local:alpha', { tags: ['beta'] }]
		]);
		const equivalentOverrides = new Map([
			['local:alpha', { tags: ['beta'] }],
			['local:zeta', { tags: ['alpha', 'utility'], id: 'ZetaOverride' }]
		]);

		const request = createModMetadataScanRequest({
			allCollections,
			workshopID: DEFAULT_CONFIG.workshopID,
			forceReload: false,
			userOverrides
		});
		const equivalentRequest = createModMetadataScanRequest({
			allCollections: new Map([...allCollections].toReversed()),
			workshopID: DEFAULT_CONFIG.workshopID,
			forceReload: false,
			userOverrides: equivalentOverrides
		});
		const forceReloadRequest = createModMetadataScanRequest({
			allCollections,
			workshopID: DEFAULT_CONFIG.workshopID,
			forceReload: true,
			userOverrides
		});

		expect(request.knownModIds).toEqual(['local:alpha', 'local:zeta', `workshop:${DEFAULT_CONFIG.workshopID}`, 'workshop:one']);
		expect(request.userOverridesKey).toEqual([
			['local:alpha', null, ['beta']],
			['local:zeta', 'ZetaOverride', ['alpha', 'utility']]
		]);
		expect(equivalentRequest.metadataScanKey).toBe(request.metadataScanKey);
		expect(forceReloadRequest.knownModIds).toEqual([`workshop:${DEFAULT_CONFIG.workshopID}`]);
	});

	it('loads config through the Effect Atom cache and updates it after writes', async () => {
		const storedConfig: AppConfig = {
			...DEFAULT_CONFIG,
			currentPath: '/settings',
			viewConfigs: {},
			ignoredValidationErrors: new Map(),
			userOverrides: new Map()
		};
		const nextConfig: AppConfig = {
			...storedConfig,
			currentPath: '/collections/main'
		};
		vi.mocked(window.electron.readConfig).mockResolvedValueOnce(storedConfig);

		await expect(readConfigCache()).resolves.toBe(storedConfig);
		expect(window.electron.readConfig).toHaveBeenCalledTimes(1);
		await expect(readConfigCache()).resolves.toBe(storedConfig);
		expect(window.electron.readConfig).toHaveBeenCalledTimes(1);

		const configValue = renderHook(() => useConfigCacheValue());
		expect(configValue.result.current).toBe(storedConfig);

		const { result } = renderHook(() => useWriteConfigMutation());
		await act(async () => {
			await result.current.mutateAsync({ nextConfig, baseConfig: storedConfig });
		});

		expect(window.electron.updateConfig).toHaveBeenCalledWith(nextConfig, storedConfig);
		expect(configValue.result.current).toEqual(nextConfig);
	});

	it('keeps accepted config and collection state when older reads finish', async () => {
		let finishConfig!: (value: AppConfig | null) => void;
		let finishList!: (value: string[]) => void;
		let finishCollection!: (value: { name: string; mods: string[] } | null) => void;
		vi.mocked(window.electron.readConfig).mockReturnValueOnce(
			new Promise((resolve) => {
				finishConfig = resolve;
			})
		);
		vi.mocked(window.electron.readCollectionsList).mockReturnValueOnce(
			new Promise((resolve) => {
				finishList = resolve;
			})
		);
		vi.mocked(window.electron.readCollection).mockReturnValueOnce(
			new Promise((resolve) => {
				finishCollection = resolve;
			})
		);
		const configRead = readConfigCache();
		const listRead = readCollectionsListCache();
		const collectionRead = readCollectionCache('default');
		const config = { ...DEFAULT_CONFIG, currentPath: '/settings' };
		const collection = { name: 'default', mods: ['new'] };
		applyAuthoritativeCollectionStateToCache({
			ok: true,
			activeCollection: collection,
			collectionNames: ['default'],
			collections: [collection],
			config
		});
		finishConfig(DEFAULT_CONFIG);
		finishList(['old']);
		finishCollection({ name: 'default', mods: ['old'] });
		await expect(configRead).resolves.toBe(config);
		await expect(listRead).resolves.toEqual(['default']);
		await expect(collectionRead).resolves.toBe(collection);
	});

	it('remains pending until all concurrent mutations finish', async () => {
		const finish: Array<() => void> = [];
		const mutation = () => new Promise<void>((resolve) => finish.push(resolve));
		const { result } = renderHook(() => useCacheMutation(mutation));
		let first!: Promise<void>;
		let second!: Promise<void>;
		act(() => {
			first = result.current.mutateAsync(undefined);
			second = result.current.mutateAsync(undefined);
		});
		expect(result.current.isPending).toBe(true);
		await act(async () => {
			finish[0]();
			await first;
		});
		expect(result.current.isPending).toBe(true);
		await act(async () => {
			finish[1]();
			await second;
		});
		expect(result.current.isPending).toBe(false);
	});

	it('writes config through the shared config persistence seam', async () => {
		const nextConfig: AppConfig = {
			...DEFAULT_CONFIG,
			currentPath: '/block-lookup',
			viewConfigs: {},
			ignoredValidationErrors: new Map(),
			userOverrides: new Map()
		};
		const commit = vi.fn<(nextConfig: AppConfig) => void>();

		await writeConfig(nextConfig);
		expect(window.electron.updateConfig).toHaveBeenCalledWith(nextConfig);
		expect(renderHook(() => useConfigCacheValue()).result.current).toEqual(nextConfig);

		await expect(persistConfigChange(undefined, commit)).resolves.toBe(true);
		expect(commit).not.toHaveBeenCalled();

		await persistConfigChange(nextConfig, commit);
		expect(commit).toHaveBeenCalledWith(nextConfig);
	});

	it('updates collection detail cache entries after collection content writes', async () => {
		const collection = { name: 'fresh', mods: ['local:mod-a'] };

		const { result } = renderHook(() => useUpdateCollectionMutation());
		await act(async () => {
			await result.current.mutateAsync(collection);
		});

		expect(window.electron.updateCollection).toHaveBeenCalledWith({
			collectionName: 'fresh',
			mods: ['local:mod-a']
		});
		expect(renderHook(() => useCollectionCacheValue('fresh')).result.current).toEqual(collection);
	});

	it('loads collection list and details through the Effect Atom cache', async () => {
		const storedCollection = { name: 'default', mods: ['local:mod-a'] };
		vi.mocked(window.electron.readCollectionsList).mockResolvedValueOnce(['default']);
		vi.mocked(window.electron.readCollection).mockResolvedValueOnce(storedCollection);

		await expect(readCollectionsListCache()).resolves.toEqual(['default']);
		await expect(readCollectionsListCache()).resolves.toEqual(['default']);
		expect(window.electron.readCollectionsList).toHaveBeenCalledTimes(1);
		expect(renderHook(() => useCollectionsListCacheValue()).result.current).toEqual(['default']);

		await expect(readCollectionCache('default')).resolves.toBe(storedCollection);
		await expect(readCollectionCache('default')).resolves.toBe(storedCollection);
		expect(window.electron.readCollection).toHaveBeenCalledTimes(1);
		expect(renderHook(() => useCollectionCacheValue('default')).result.current).toBe(storedCollection);
	});

	it('loads mod metadata through the Effect Atom cache and preserves force reload behavior', async () => {
		const userOverrides = new Map([['local:fresh', { tags: ['alpha'] }]]);
		const scanRequest = createModMetadataScanRequest({
			allCollections: new Map([['default', { name: 'default', mods: ['local:fresh'] }]]),
			workshopID: DEFAULT_CONFIG.workshopID,
			forceReload: false,
			userOverrides
		});
		const refreshedMods = new SessionMods('', [{ uid: 'local:fresh', id: 'Fresh', name: 'Fresh', type: ModType.LOCAL }]);
		vi.mocked(window.electron.readModMetadata).mockResolvedValue(refreshedMods);

		await expect(
			readModMetadataCache({
				localDir: 'C:\\mods',
				scanRequest,
				forceReload: false,
				attempt: 0,
				userOverrides,
				treatNuterraSteamBetaAsEquivalent: false
			})
		).resolves.toBeInstanceOf(SessionMods);
		await readModMetadataCache({
			localDir: 'C:\\mods',
			scanRequest,
			forceReload: false,
			attempt: 0,
			userOverrides,
			treatNuterraSteamBetaAsEquivalent: false
		});
		expect(window.electron.readModMetadata).toHaveBeenCalledTimes(1);
		expect(window.electron.readModMetadata).toHaveBeenCalledWith('C:\\mods', scanRequest.knownModIds, {
			treatNuterraSteamBetaAsEquivalent: false
		});

		await readModMetadataCache({
			localDir: 'C:\\mods',
			scanRequest,
			forceReload: true,
			attempt: 0,
			userOverrides,
			treatNuterraSteamBetaAsEquivalent: false
		});
		expect(window.electron.readModMetadata).toHaveBeenCalledTimes(2);
	});

	it('loads game-running status through the Effect Atom cache', async () => {
		vi.mocked(window.electron.isGameRunning).mockResolvedValueOnce(true);

		await expect(readGameRunningCache()).resolves.toBe(true);
		await expect(readGameRunningCache()).resolves.toBe(true);

		expect(window.electron.isGameRunning).toHaveBeenCalledTimes(1);
	});

	it('applies successful Collection Lifecycle Command results to renderer cache projections', () => {
		const defaultCollection = { name: 'default', mods: ['local:old'] };
		const renamedCollection = { name: 'renamed', mods: ['local:new'] };
		const nextConfig: AppConfig = {
			...DEFAULT_CONFIG,
			activeCollection: 'renamed',
			viewConfigs: {},
			ignoredValidationErrors: new Map(),
			userOverrides: new Map()
		};
		applyAuthoritativeCollectionStateToCache({
			ok: true,
			activeCollection: defaultCollection,
			collectionNames: ['default'],
			collections: [defaultCollection],
			config: DEFAULT_CONFIG
		});

		applyCollectionLifecycleResultToCache({
			ok: true,
			activeCollection: renamedCollection,
			collections: [renamedCollection],
			collectionNames: ['renamed'],
			config: nextConfig
		});

		expect(renderHook(() => useConfigCacheValue()).result.current).toEqual(nextConfig);
		expect(renderHook(() => useCollectionsListCacheValue()).result.current).toEqual(['renamed']);
		expect(renderHook(() => useCollectionCacheValue('renamed')).result.current).toBe(renamedCollection);
		expect(renderHook(() => useCollectionCacheValue('default')).result.current).toBeUndefined();
	});

	it('loads Block Lookup bootstrap and search through named cache helpers', async () => {
		const settings = {
			workshopRoot: 'C:\\Steam\\steamapps\\workshop\\content\\285920',
			renderedPreviewsEnabled: false
		};
		const stats = {
			sources: 1,
			scanned: 1,
			skipped: 0,
			removed: 0,
			blocks: 2,
			updatedBlocks: 1,
			renderedPreviewsEnabled: false,
			renderedPreviews: 0,
			unavailablePreviews: 0,
			builtAt: new Date(0).toISOString()
		};
		const searchResult = { rows: [], stats };
		vi.mocked(window.electron.readBlockLookupSettings).mockResolvedValueOnce(settings);
		vi.mocked(window.electron.getBlockLookupStats).mockResolvedValueOnce(stats);
		vi.mocked(window.electron.searchBlockLookup).mockResolvedValueOnce(searchResult);

		await expect(fetchBlockLookupBootstrap()).resolves.toEqual([settings, stats]);
		await expect(fetchBlockLookupBootstrap()).resolves.toEqual([settings, stats]);
		await expect(fetchBlockLookupSearch({ query: 'cab', limit: 50 })).resolves.toBe(searchResult);
		await expect(fetchBlockLookupSearch({ query: 'cab', limit: 50 })).resolves.toBe(searchResult);

		expect(getBlockLookupBootstrapCacheData()).toEqual([settings, stats]);
		expect(window.electron.readBlockLookupSettings).toHaveBeenCalledTimes(1);
		expect(window.electron.getBlockLookupStats).toHaveBeenCalledTimes(1);
		expect(window.electron.searchBlockLookup).toHaveBeenCalledTimes(1);
		expect(window.electron.searchBlockLookup).toHaveBeenCalledWith({ query: 'cab', limit: 50 });
	});

	it('does not repopulate invalidated search data when an older request completes', async () => {
		const stale = { rows: [], stats: null };
		const fresh = { rows: [], stats: null };
		let finishOld!: (result: typeof stale) => void;
		vi.mocked(window.electron.searchBlockLookup)
			.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finishOld = resolve;
					})
			)
			.mockResolvedValueOnce(fresh);

		const oldRequest = fetchBlockLookupSearch({ query: 'cab' });
		await vi.waitFor(() => expect(finishOld).toBeDefined());
		await invalidateBlockLookupSearchQueries();
		finishOld(stale);
		await oldRequest;
		await expect(fetchBlockLookupSearch({ query: 'cab' })).resolves.toBe(fresh);
		expect(window.electron.searchBlockLookup).toHaveBeenCalledTimes(2);
	});

	it('keeps the newest result when same-key searches complete out of order', async () => {
		const stale = { rows: [], stats: null };
		const fresh = { rows: [], stats: null };
		let finishOld!: (result: typeof stale) => void;
		vi.mocked(window.electron.searchBlockLookup)
			.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finishOld = resolve;
					})
			)
			.mockResolvedValueOnce(fresh);
		const old = fetchBlockLookupSearch({ query: 'cab' });
		await vi.waitFor(() => expect(finishOld).toBeDefined());
		await fetchBlockLookupSearch({ query: 'cab' });
		finishOld(stale);
		await old;
		await expect(fetchBlockLookupSearch({ query: 'cab' })).resolves.toBe(fresh);
	});

	it('does not overwrite newer bootstrap data when an older request completes', async () => {
		const oldSettings = { workshopRoot: 'old', renderedPreviewsEnabled: false };
		const newSettings = { workshopRoot: 'new', renderedPreviewsEnabled: true };
		let finishOld!: (settings: typeof oldSettings) => void;
		vi.mocked(window.electron.readBlockLookupSettings).mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finishOld = resolve;
				})
		);
		vi.mocked(window.electron.getBlockLookupStats).mockResolvedValueOnce(null);

		const oldRequest = fetchBlockLookupBootstrap();
		await vi.waitFor(() => expect(finishOld).toBeDefined());
		setBlockLookupBootstrapQueryData([newSettings, null]);
		finishOld(oldSettings);
		await expect(oldRequest).resolves.toEqual([newSettings, null]);
		expect(getBlockLookupBootstrapCacheData()).toEqual([newSettings, null]);
	});

	it('retries a bootstrap read invalidated before fresh data is cached', async () => {
		const oldSettings = { workshopRoot: 'old', renderedPreviewsEnabled: false };
		const newSettings = { workshopRoot: 'new', renderedPreviewsEnabled: true };
		let finishOld!: (settings: typeof oldSettings) => void;
		vi.mocked(window.electron.readBlockLookupSettings)
			.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finishOld = resolve;
					})
			)
			.mockResolvedValueOnce(newSettings);
		vi.mocked(window.electron.getBlockLookupStats).mockResolvedValue(null);

		const oldRequest = fetchBlockLookupBootstrap();
		await vi.waitFor(() => expect(finishOld).toBeDefined());
		vi.mocked(window.electron.buildBlockLookupIndex).mockResolvedValueOnce({
			stats: {
				sources: 0,
				scanned: 0,
				skipped: 0,
				removed: 0,
				blocks: 0,
				updatedBlocks: 0,
				renderedPreviewsEnabled: false,
				renderedPreviews: 0,
				unavailablePreviews: 0
			}
		});
		const { result } = renderHook(() => useBuildBlockLookupIndexMutation());
		await act(async () => {
			await result.current.mutateAsync({});
		});
		finishOld(oldSettings);
		await expect(oldRequest).resolves.toEqual([newSettings, null]);
		expect(getBlockLookupBootstrapCacheData()).toEqual([newSettings, null]);
	});
});
