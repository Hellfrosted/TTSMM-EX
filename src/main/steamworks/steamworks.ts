// A wrapper interface around Greenworks written in ts
import { createRequire } from 'node:module';
import log from 'electron-log';
import {
	// Steam API
	EResult,
	ExtendedSteamUGCDetails,
	// ISteamUGC
	GetItemsProps,
	GetUserItemsProps,
	ItemInstallInfo,
	ProgressCallback,
	PublishWorkshopFileProps,
	SteamErrorCallback,
	// IFriends
	SteamID,
	SteamPageResults,
	SteamUGCDetails,
	SynchronizeItemsProps,
	UGCItemState,
	UpdatePublishedWorkshopFileProps,
	// Steamworks
	ValidGreenworksChannels,
	WorkshopFileType
} from './types';

let greenworksModule: unknown;
let greenworksLoadError: Error | undefined;

// The bundled main process is CJS and has a global require; ESM contexts
// (e.g. the vite-plus/register Electron worker scripts) do not, so fall
// back to createRequire anchored at this module.
const nativeRequire = typeof require === 'function' ? require : createRequire(import.meta.url);

const getGreenworksModule = () => {
	if (greenworksModule) {
		return greenworksModule;
	}
	if (greenworksLoadError) {
		return undefined;
	}
	try {
		greenworksModule = nativeRequire('greenworks');
		return greenworksModule;
	} catch (error) {
		greenworksLoadError = error instanceof Error ? error : new Error(String(error));
		return undefined;
	}
};

const getGreenworksUnavailableMessage = () => {
	const details = greenworksLoadError ? ` Details: ${greenworksLoadError.message}` : '';
	return `Greenworks native module is unavailable. Run "pnpm run setup:steamworks" after installing the Steamworks SDK if you need Steam integration locally.${details}`;
};

type RawWorkshopItem = {
	publishedFileId: string | bigint;
	children?: unknown;
	tags?: unknown;
	tagsDisplayNames?: unknown;
	acceptForUse?: boolean;
	acceptedForUse?: boolean;
};

type NormalizedWorkshopItem<T extends RawWorkshopItem> = Omit<T, 'publishedFileId' | 'children'> & {
	publishedFileId: bigint;
	children?: bigint[];
};

interface RawSteamPageResults {
	items: RawWorkshopItem[];
	totalItems: number;
	numReturned: number;
}

type SteamworksEventCallback = (...props: unknown[]) => void;
type GreenworksItemQueryOptions = NonNullable<GetItemsProps['options']>;
type GreenworksUserItemQueryOptions = NonNullable<GetUserItemsProps['options']>;
type GreenworksSynchronizeOptions = NonNullable<SynchronizeItemsProps['options']>;
type GreenworksWorkshopFileOptions = NonNullable<PublishWorkshopFileProps['options']>;
type GreenworksPageResultsCallback = (results: Partial<SteamPageResults> | RawWorkshopItem[]) => void;

interface GreenworksNative {
	Utils: {
		move: (
			source_dir: string,
			target_dir: string,
			success_callback: (() => void) | undefined,
			error_callback: SteamErrorCallback | undefined
		) => void;
		createArchive: (
			zip_file_path: string,
			source_dir: string,
			password: string,
			compress_level: string,
			success_callback: () => void,
			error_callback: SteamErrorCallback | undefined
		) => void;
		extractArchive: (
			zip_file_path: string,
			extract_dir: string,
			password: string,
			success_callback: () => void,
			error_callback: SteamErrorCallback | undefined
		) => void;
	};
	init: () => boolean;
	on: (channel: ValidGreenworksChannels, callback: SteamworksEventCallback) => void;
	requestUserInformation: (raw_steam_id: string, require_name_only: boolean) => boolean;
	getSmallFriendAvatar: (raw_steam_id: string) => number;
	getMediumFriendAvatar: (raw_steam_id: string) => number;
	getLargeFriendAvatar: (raw_steam_id: string) => number;
	getFriendPersonaName: (raw_steam_id: string) => string;
	getImageSize: (handle: number) => { height?: number; width?: number };
	getImageRGBA: (handle: number) => Buffer;
	getAppInstallDir: (app_id: number) => string;
	getAppBuildId: () => number;
	getAppId: () => number;
	getSteamId: () => SteamID;
	isAppInstalled: (app_id: number) => boolean;
	isSubscribedApp: (app_id: number) => boolean;
	getLaunchCommandLine: () => string;
	fileShare: (file_path: string, success_callback: (file_handle: string) => void, error_callback?: SteamErrorCallback) => boolean;
	ugcDownloadItem: (published_file_id: string, success_callback: (result: EResult) => void, error_callback?: SteamErrorCallback) => void;
	ugcUnsubscribe: (published_file_id: string, success_callback: (result: EResult) => void, error_callback?: SteamErrorCallback) => void;
	ugcSubscribe: (published_file_id: string, success_callback: (result: EResult) => void, error_callback?: SteamErrorCallback) => void;
	ugcCreateItem: (
		options: { app_id: number; file_type: WorkshopFileType },
		success_callback: (id: string) => void,
		error_callback?: SteamErrorCallback
	) => boolean;
	ugcShowOverlay: (published_file_id?: string) => boolean;
	ugcGetItemState: (published_file_id: string) => UGCItemState;
	ugcGetItemInstallInfo: (published_file_id: string) => ItemInstallInfo | undefined;
	getSubscribedItems?: () => unknown[];
	getUGCDetails: (workshop_ids: string[], success_callback: GreenworksPageResultsCallback, error_callback?: SteamErrorCallback) => void;
	_ugcGetItems: (
		options: GreenworksItemQueryOptions,
		ugc_matching_type: GetItemsProps['ugc_matching_type'],
		ugc_query_type: GetItemsProps['ugc_query_type'],
		success_callback: GreenworksPageResultsCallback,
		error_callback: SteamErrorCallback
	) => void;
	_ugcGetUserItems: (
		options: GreenworksUserItemQueryOptions,
		ugc_matching_type: GetUserItemsProps['ugc_matching_type'],
		ugc_list_sort_order: GetUserItemsProps['ugc_list_sort_order'],
		ugc_list: GetUserItemsProps['ugc_list'],
		success_callback: GreenworksPageResultsCallback,
		error_callback: SteamErrorCallback
	) => void;
	_ugcSynchronizeItems: (
		options: GreenworksSynchronizeOptions,
		sync_dir: string,
		success_callback: (results: unknown) => void,
		error_callback: SteamErrorCallback
	) => void;
	_publishWorkshopFile: (
		options: GreenworksWorkshopFileOptions,
		file_path: string,
		image_path: string,
		title: string,
		description: string,
		success_callback: (publish_file_handle: string) => void,
		error_callback: SteamErrorCallback
	) => void;
	_updatePublishedWorkshopFile: (
		options: GreenworksWorkshopFileOptions,
		published_file_handle: string,
		file_path: string,
		image_path: string,
		title: string,
		description: string,
		success_callback: UpdatePublishedWorkshopFileProps['success_callback'],
		error_callback: SteamErrorCallback
	) => void;
	ugcPublish: (
		file_name: string,
		title: string,
		description: string,
		image_name: string,
		success_callback: (published_file_handle: string) => void,
		error_callback?: SteamErrorCallback,
		progress_callback?: ProgressCallback
	) => void;
	ugcPublishUpdate: (
		published_file_id: string,
		file_name: string,
		title: string,
		description: string,
		image_name: string,
		success_callback: () => void,
		error_callback?: SteamErrorCallback,
		progress_callback?: ProgressCallback
	) => void;
}

function normalizeWorkshopChildren(children: unknown): bigint[] | undefined {
	if (!Array.isArray(children)) {
		return undefined;
	}

	return children.map((workshopID) => BigInt(String(workshopID)));
}

function normalizeWorkshopTag(tag: unknown): string | null {
	if (typeof tag === 'string') {
		const trimmedTag = tag.trim();
		return trimmedTag.length > 0 ? trimmedTag : null;
	}

	if (!tag || typeof tag !== 'object' || Array.isArray(tag)) {
		return null;
	}

	const value = Reflect.get(tag, 'tag') ?? Reflect.get(tag, 'displayName') ?? Reflect.get(tag, 'display_name') ?? Reflect.get(tag, 'name');
	if (typeof value !== 'string') {
		return null;
	}

	const trimmedTag = value.trim();
	return trimmedTag.length > 0 ? trimmedTag : null;
}

function normalizeWorkshopTags(tags: unknown): string[] {
	if (Array.isArray(tags)) {
		return tags.flatMap((tag) => {
			const normalizedTag = normalizeWorkshopTag(tag);
			return normalizedTag ? [normalizedTag] : [];
		});
	}
	if (typeof tags !== 'string') {
		return [];
	}

	return tags.split(',').flatMap((tag) => {
		const trimmedTag = tag.trim();
		return trimmedTag.length > 0 ? [trimmedTag] : [];
	});
}

function normalizeSteamPageResults(apiResults: Partial<SteamPageResults> | RawWorkshopItem[] | undefined): RawSteamPageResults {
	const items = (Array.isArray(apiResults) ? apiResults : Array.isArray(apiResults?.items) ? apiResults.items : []) as RawWorkshopItem[];
	if (!Array.isArray(apiResults) && !Array.isArray(apiResults?.items)) {
		log.warn('Steamworks returned page results without an items array. Treating the response as empty.');
	}

	return {
		items,
		totalItems: !Array.isArray(apiResults) && typeof apiResults?.totalItems === 'number' ? apiResults.totalItems : items.length,
		numReturned: !Array.isArray(apiResults) && typeof apiResults?.numReturned === 'number' ? apiResults.numReturned : items.length
	};
}

export function normalizeWorkshopItem<T extends RawWorkshopItem>(result: T): NormalizedWorkshopItem<T> {
	const normalizedTags = normalizeWorkshopTags(
		Array.isArray(result.tagsDisplayNames) && result.tagsDisplayNames.length > 0 ? result.tagsDisplayNames : result.tags
	);

	return {
		...result,
		acceptForUse: typeof result.acceptForUse === 'boolean' ? result.acceptForUse : !!result.acceptedForUse,
		publishedFileId: typeof result.publishedFileId === 'bigint' ? result.publishedFileId : BigInt(result.publishedFileId),
		children: normalizeWorkshopChildren(result.children),
		tags: normalizedTags,
		tagsDisplayNames: normalizedTags
	};
}

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the Proxy target is never read; the get trap forwards to the loaded greenworks module, typed as GreenworksNative.
const greenworks = new Proxy({} as GreenworksNative, {
	get: (_target, property) => {
		const loaded = getGreenworksModule();
		if (!loaded) {
			throw new Error(getGreenworksUnavailableMessage());
		}
		const value = Reflect.get(loaded, property);
		return typeof value === 'function' ? value.bind(loaded) : value;
	}
});

function wrapCallbackForWorkshopIDConversion(callback: (results: SteamPageResults) => void) {
	return (apiResults: Partial<SteamPageResults> | RawWorkshopItem[]) => {
		const { items, totalItems, numReturned } = normalizeSteamPageResults(apiResults);
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- vendor boundary: greenworks returns partial items; normalizeWorkshopItem fills the SteamUGCDetails shape, and the remaining fields are populated by the native payload passthrough in normalizeWorkshopItem.
		const normalizedItems = items.map((result) => normalizeWorkshopItem(result)) as SteamUGCDetails[];
		callback({
			items: normalizedItems,
			totalItems,
			numReturned
		});
	};
}

function resolvePageQueryOptions(options: { app_id: number; page_num: number; required_tag?: string } | undefined) {
	const actualOptions: { app_id: number; page_num: number; required_tag?: string } =
		options && Object.keys(options).length > 0 ? options : { app_id: greenworks.getAppId(), page_num: 1 };
	if (!actualOptions.required_tag) {
		actualOptions.required_tag = '';
	}
	return actualOptions;
}

class SteamworksAPI {
	init(): boolean {
		return greenworks.init();
	}

	// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- Args is inferred from the callback argument at each call site; it appears once in the signature by design.
	on<Args extends unknown[]>(channel: ValidGreenworksChannels, callback: (...props: Args) => void) {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- greenworks.on accepts an untyped (...props: unknown[]) callback; Args is constrained to unknown[] above.
		greenworks.on(channel, callback as SteamworksEventCallback);
	}

	// Friends
	/**
	 * Requests information about a user (persona name & avatar). Returns true, it means that data is being requested, and a persona-state-changed event will be emitted when it's retrieved; if returns false, it means that we already have all the details about that user, and functions can be called immediately.
	 * If require_name_only is true, then the avatar of a user isn't downloaded (it's a lot slower to download avatars and churns the local cache, so if you don't need avatars, don't request them).
	 */
	requestUserInformation(raw_steam_id: string, require_name_only: boolean): boolean {
		return greenworks.requestUserInformation(raw_steam_id, require_name_only);
	}

	getSmallFriendAvatar(raw_steam_id: string): number {
		return greenworks.getSmallFriendAvatar(raw_steam_id);
	}

	getMediumFriendAvatar(raw_steam_id: string): number {
		return greenworks.getMediumFriendAvatar(raw_steam_id);
	}

	/**
	 * Gets the large (128*128) avatar. Returns an integer handle which is used in getImageRGBA();
	 * returns 0 if none set; returns -1 if this image has yet to be loaded, in this case you should wait for avatar-image-loaded event. */
	getLargeFriendAvatar(raw_steam_id: string): number {
		return greenworks.getLargeFriendAvatar(raw_steam_id);
	}

	getFriendPersonaName(raw_steam_id: string): string {
		return greenworks.getFriendPersonaName(raw_steam_id);
	}

	// Settings
	getImageSize(handle: number): { height?: number; width?: number } {
		return greenworks.getImageSize(handle);
	}

	getImageRGBA(handle: number): Buffer {
		return greenworks.getImageRGBA(handle);
	}

	getAppInstallDir(app_id: number): string {
		return greenworks.getAppInstallDir(app_id);
	}

	getAppBuildId(): number {
		return greenworks.getAppBuildId();
	}

	getAppId(): number {
		return greenworks.getAppId();
	}

	getSteamId(): SteamID {
		return greenworks.getSteamId();
	}

	isAppInstalled(app_id?: number): boolean {
		return greenworks.isAppInstalled(app_id ?? greenworks.getAppId());
	}

	isSubscribedApp(app_id?: number): boolean {
		return greenworks.isSubscribedApp(app_id ?? greenworks.getAppId());
	}

	getLaunchCommandLine(): string {
		return greenworks.getLaunchCommandLine();
	}

	// Utils
	move(source_dir: string, target_dir: string, success_callback?: () => void, error_callback?: SteamErrorCallback) {
		greenworks.Utils.move(source_dir, target_dir, success_callback, error_callback);
	}

	createArchive(
		zip_file_path: string,
		source_dir: string,
		password: string,
		compress_level: string,
		success_callback: () => void,
		error_callback?: SteamErrorCallback
	) {
		greenworks.Utils.createArchive(zip_file_path, source_dir, password, compress_level, success_callback, error_callback);
	}

	extractArchive(
		zip_file_path: string,
		extract_dir: string,
		password: string,
		success_callback: () => void,
		error_callback?: SteamErrorCallback
	) {
		greenworks.Utils.extractArchive(zip_file_path, extract_dir, password, success_callback, error_callback);
	}

	// ISteamUGC
	fileShare(file_path: string, success_callback: (file_handle: string) => void, error_callback?: SteamErrorCallback) {
		return greenworks.fileShare(file_path, success_callback, error_callback);
	}

	ugcDownloadItem(published_file_id: bigint, success_callback: (result: EResult) => void, error_callback?: SteamErrorCallback) {
		return greenworks.ugcDownloadItem(published_file_id.toString(), success_callback, error_callback);
	}

	ugcUnsubscribe(published_file_id: bigint, success_callback: (result: EResult) => void, error_callback?: SteamErrorCallback) {
		return greenworks.ugcUnsubscribe(published_file_id.toString(), success_callback, error_callback);
	}

	ugcSubscribe(published_file_id: bigint, success_callback: (result: EResult) => void, error_callback?: SteamErrorCallback) {
		return greenworks.ugcSubscribe(published_file_id.toString(), success_callback, error_callback);
	}

	ugcCreateItem(type: WorkshopFileType, success_callback: (id: string) => void, error_callback?: SteamErrorCallback) {
		return greenworks.ugcCreateItem(
			{
				app_id: greenworks.getAppId(),
				file_type: type
			},
			success_callback,
			error_callback
		);
	}

	ugcShowOverlay(published_file_id?: bigint) {
		return greenworks.ugcShowOverlay(published_file_id?.toString());
	}

	ugcGetItemState(published_file_id: bigint): UGCItemState {
		return greenworks.ugcGetItemState(published_file_id.toString());
	}

	ugcGetItemInstallInfo(published_file_id: bigint): ItemInstallInfo | undefined {
		return greenworks.ugcGetItemInstallInfo(published_file_id.toString());
	}

	getSubscribedItems(): bigint[] {
		if (typeof greenworks.getSubscribedItems !== 'function') {
			log.debug('Steamworks binding does not expose getSubscribedItems directly. Returning an empty list.');
			return [];
		}

		const subscribedItems = greenworks.getSubscribedItems();
		if (!Array.isArray(subscribedItems)) {
			log.warn('Steamworks returned subscribed items without an array payload. Treating the response as empty.');
			return [];
		}

		return subscribedItems.flatMap((workshopID) => {
			try {
				const id = BigInt(String(workshopID));
				return id > 0 ? [id] : [];
			} catch {
				return [];
			}
		});
	}

	getUGCDetails(workshop_ids: string[], success_callback: (items: SteamUGCDetails[]) => void, error_callback?: SteamErrorCallback) {
		greenworks.getUGCDetails(
			workshop_ids,
			(results: Partial<SteamPageResults> | RawWorkshopItem[]) => {
				const { items } = normalizeSteamPageResults(results);
				return success_callback(
					// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- vendor boundary: greenworks returns partial items; normalizeWorkshopItem spreads the native payload and fills the SteamUGCDetails shape.
					items.map((result) => normalizeWorkshopItem(result)) as SteamUGCDetails[]
				);
			},
			error_callback
		);
	}

	ugcGetItems(props: GetItemsProps) {
		const { options, ugc_matching_type, ugc_query_type, success_callback, error_callback } = props;
		const actualOptions = resolvePageQueryOptions(options);
		// oxlint-disable-next-line eslint/no-underscore-dangle -- property name mirrors the greenworks native module API.
		greenworks._ugcGetItems(
			actualOptions,
			ugc_matching_type,
			ugc_query_type,
			wrapCallbackForWorkshopIDConversion(success_callback),
			error_callback
		);
	}

	ugcGetUserItems(props: GetUserItemsProps) {
		const { options, ugc_matching_type, ugc_list_sort_order, ugc_list, success_callback, error_callback } = props;
		const actualOptions = resolvePageQueryOptions(options);
		// oxlint-disable-next-line eslint/no-underscore-dangle -- property name mirrors the greenworks native module API.
		greenworks._ugcGetUserItems(
			actualOptions,
			ugc_matching_type,
			ugc_list_sort_order,
			ugc_list,
			wrapCallbackForWorkshopIDConversion(success_callback),
			error_callback
		);
	}

	ugcSynchronizeItems(props: SynchronizeItemsProps) {
		const { options, sync_dir, success_callback, error_callback } = props;
		const actualOptions: GreenworksSynchronizeOptions =
			options && Object.keys(options).length > 0
				? options
				: {
						app_id: greenworks.getAppId(),
						page_num: 1
					};
		// oxlint-disable-next-line eslint/no-underscore-dangle -- property name mirrors the greenworks native module API.
		greenworks._ugcSynchronizeItems(
			actualOptions,
			sync_dir,
			(results: unknown) => {
				const normalizedResults = Array.isArray(results)
					? // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- vendor boundary: greenworks synchronize callback delivers untyped native items; normalizeWorkshopItem below spreads the native payload into the extended shape.
						(results as ExtendedSteamUGCDetails[])
					: [];
				if (!Array.isArray(results)) {
					log.warn('Steamworks returned synchronize items without an array payload. Treating the response as empty.');
				}
				success_callback(normalizedResults.map((result) => normalizeWorkshopItem(result)) as ExtendedSteamUGCDetails[]);
			},
			error_callback
		);
	}

	publishWorkshopFile(props: PublishWorkshopFileProps) {
		const { options, file_path, image_path, title, description, success_callback, error_callback } = props;
		const actualOptions: GreenworksWorkshopFileOptions =
			options && Object.keys(options).length > 0
				? options
				: {
						tags: [], // No tags are set,
						app_id: greenworks.getAppId()
					};
		// oxlint-disable-next-line eslint/no-underscore-dangle -- property name mirrors the greenworks native module API.
		greenworks._publishWorkshopFile(actualOptions, file_path, image_path, title, description, success_callback, error_callback);
	}

	updatePublishedWorkshopFile(props: UpdatePublishedWorkshopFileProps) {
		const { options, published_file_handle, file_path, image_path, title, description, success_callback, error_callback } = props;
		const actualOptions: GreenworksWorkshopFileOptions =
			options && Object.keys(options).length > 0
				? options
				: {
						app_id: greenworks.getAppId(),
						tags: [] // No tags are set
					};
		actualOptions.app_id = greenworks.getAppId();
		// oxlint-disable-next-line eslint/no-underscore-dangle -- property name mirrors the greenworks native module API.
		greenworks._updatePublishedWorkshopFile(
			actualOptions,
			published_file_handle,
			file_path,
			image_path,
			title,
			description,
			success_callback,
			error_callback
		);
	}

	ugcPublish(
		file_name: string,
		title: string,
		description: string,
		image_name: string,
		success_callback: (published_file_handle: string) => void,
		error_callback?: SteamErrorCallback,
		progress_callback?: ProgressCallback
	) {
		greenworks.ugcPublish(file_name, title, description, image_name, success_callback, error_callback, progress_callback);
	}

	ugcPublishUpdate(
		published_file_id: string,
		file_name: string,
		title: string,
		description: string,
		image_name: string,
		success_callback: () => void,
		error_callback?: SteamErrorCallback,
		progress_callback?: ProgressCallback
	) {
		greenworks.ugcPublishUpdate(
			published_file_id,
			file_name,
			title,
			description,
			image_name,
			success_callback,
			error_callback,
			progress_callback
		);
	}
}

export default new SteamworksAPI();
