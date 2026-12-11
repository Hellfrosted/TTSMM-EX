import type { ElectronApi, Unsubscribe } from './electron-api';
import { ValidChannel } from './ipc';

type IpcInvokeMethod = Exclude<
	{
		[K in keyof ElectronApi]: ElectronApi[K] extends (...args: never[]) => Promise<unknown> ? K : never;
	}[keyof ElectronApi],
	never
>;
type IpcSubscriptionMethod = Exclude<
	{
		[K in keyof ElectronApi]: ElectronApi[K] extends (...args: never[]) => Unsubscribe ? K : never;
	}[keyof ElectronApi],
	never
>;
type IpcSendMethod = Exclude<
	{
		[K in keyof ElectronApi]: ElectronApi[K] extends (...args: never[]) => void ? K : never;
	}[keyof ElectronApi],
	IpcInvokeMethod | IpcSubscriptionMethod
>;

export const ipcInvokeChannels = {
	autoDetectBlockLookupWorkshopRoot: ValidChannel.BLOCK_LOOKUP_AUTODETECT_WORKSHOP_ROOT,
	addStablePopulationEntry: ValidChannel.POPULATION_POOL_STABLE_ADD,
	buildBlockLookupIndex: ValidChannel.BLOCK_LOOKUP_BUILD_INDEX,
	createWorkshopPopulationRequest: ValidChannel.POPULATION_POOL_CREATE_WORKSHOP_REQUEST,
	disablePopulationEntry: ValidChannel.POPULATION_POOL_DISABLE,
	discoverGameExecutable: ValidChannel.DISCOVER_GAME_EXEC,
	downloadMod: ValidChannel.DOWNLOAD_MOD,
	fetchWorkshopDependencies: ValidChannel.FETCH_WORKSHOP_DEPENDENCIES,
	getModsBrowserCatalogue: ValidChannel.MODS_BROWSER_CATALOGUE,
	refreshModsBrowserCatalogue: ValidChannel.MODS_BROWSER_REFRESH,
	getBlockLookupStats: ValidChannel.BLOCK_LOOKUP_STATS,
	getUserDataPath: ValidChannel.USER_DATA_PATH,
	isGameRunning: ValidChannel.GAME_RUNNING,
	launchGame: ValidChannel.LAUNCH_GAME,
	pathExists: ValidChannel.PATH_EXISTS,
	readBlockLookupSettings: ValidChannel.BLOCK_LOOKUP_READ_SETTINGS,
	readCollection: ValidChannel.READ_COLLECTION,
	readCollectionsList: ValidChannel.READ_COLLECTIONS,
	readConfig: ValidChannel.READ_CONFIG,
	readModMetadata: ValidChannel.READ_MOD_METADATA,
	resolveStartupCollection: ValidChannel.RESOLVE_STARTUP_COLLECTION,
	createCollectionLifecycle: ValidChannel.CREATE_COLLECTION_LIFECYCLE,
	deleteCollectionLifecycle: ValidChannel.DELETE_COLLECTION_LIFECYCLE,
	duplicateCollectionLifecycle: ValidChannel.DUPLICATE_COLLECTION_LIFECYCLE,
	renameCollectionLifecycle: ValidChannel.RENAME_COLLECTION_LIFECYCLE,
	saveBlockLookupSettings: ValidChannel.BLOCK_LOOKUP_SAVE_SETTINGS,
	scanPopulationPool: ValidChannel.POPULATION_POOL_SCAN,
	searchBlockLookup: ValidChannel.BLOCK_LOOKUP_SEARCH,
	selectPath: ValidChannel.SELECT_PATH,
	steamworksInited: ValidChannel.STEAMWORKS_INITED,
	subscribeMod: ValidChannel.SUBSCRIBE_MOD,
	switchCollectionLifecycle: ValidChannel.SWITCH_COLLECTION_LIFECYCLE,
	unsubscribeMod: ValidChannel.UNSUBSCRIBE_MOD,
	restorePopulationEntry: ValidChannel.POPULATION_POOL_RESTORE,
	updateCollection: ValidChannel.UPDATE_COLLECTION,
	updateConfig: ValidChannel.UPDATE_CONFIG
} satisfies Record<IpcInvokeMethod, ValidChannel>;

export const ipcSendChannels = {
	openModBrowser: ValidChannel.OPEN_MOD_BROWSER,
	openModContextMenu: ValidChannel.OPEN_MOD_CONTEXT_MENU,
	openModSteam: ValidChannel.OPEN_MOD_STEAM,
	updateLogLevel: ValidChannel.UPDATE_LOG_LEVEL
} satisfies Record<IpcSendMethod, ValidChannel>;

export const ipcSubscriptionChannels = {
	onBlockLookupIndexProgress: ValidChannel.BLOCK_LOOKUP_INDEX_PROGRESS,
	onModMetadataUpdate: ValidChannel.MOD_METADATA_UPDATE,
	onModRefreshRequested: ValidChannel.MOD_REFRESH_REQUESTED,
	onProgressChange: ValidChannel.PROGRESS_CHANGE,
	onReloadSteamworks: ValidChannel.RELOAD_STEAMWORKS
} satisfies Record<IpcSubscriptionMethod, ValidChannel>;
