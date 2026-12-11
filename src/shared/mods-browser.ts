export type ModsBrowserItemState = 'installed' | 'not-subscribed' | 'subscribed' | 'unknown';

export type ModsBrowserStateFilter = 'all' | ModsBrowserItemState;

export type ModsBrowserSortKey = 'author' | 'dependencies' | 'size' | 'status' | 'tags' | 'title' | 'updated';

export type ModsBrowserSortDirection = 'ascend' | 'descend';

export interface ModsBrowserItem {
	workshopId: string;
	title: string;
	description: string;
	authorName?: string;
	tags: string[];
	fileSize: number;
	previewUrl?: string;
	timeCreated: number;
	timeUpdated: number;
	visibility: number;
	/** Null when Steamworks could not report local subscription state. */
	subscribed: boolean | null;
	installed: boolean | null;
	downloading: boolean | null;
	downloadPending: boolean | null;
	needsUpdate: boolean | null;
	/** Workshop children, which this app treats as Steam dependencies. */
	dependencyIds: string[];
	dependencyNames: Record<string, string>;
}

export interface ModsBrowserCatalogue {
	items: ModsBrowserItem[];
	/** ISO timestamp of the bundled Workshop snapshot this catalogue starts from. */
	snapshotGeneratedAt: string;
	/** Epoch milliseconds when this catalogue response was built. */
	fetchedAt: number;
	steamworksReady: boolean;
	warnings: string[];
}

export type ModsBrowserRefreshMode = 'steamworks' | 'web-api';

export interface ModsBrowserRefreshRequest {
	mode: ModsBrowserRefreshMode;
}

export interface ModsBrowserRefreshResult {
	status: 'failed' | 'steamworks-unavailable' | 'updated';
	mode: ModsBrowserRefreshMode;
	message: string;
	catalogue: ModsBrowserCatalogue;
}

export interface ModsBrowserItemFilter {
	query: string;
	state: ModsBrowserStateFilter;
	tag?: string;
}

export function getModsBrowserItemState(item: ModsBrowserItem): ModsBrowserItemState {
	if (item.subscribed === null) {
		return 'unknown';
	}
	if (item.installed) {
		return 'installed';
	}
	return item.subscribed ? 'subscribed' : 'not-subscribed';
}

export function getModsBrowserItemStateLabel(state: ModsBrowserItemState): string {
	switch (state) {
		case 'installed':
			return 'Installed';
		case 'not-subscribed':
			return 'Not subscribed';
		case 'subscribed':
			return 'Subscribed';
		case 'unknown':
			return 'State unknown';
		default:
			return 'State unknown';
	}
}

export function countModsBrowserItemsByState(items: readonly ModsBrowserItem[]): Record<ModsBrowserItemState, number> & { total: number } {
	const counts: Record<ModsBrowserItemState, number> = { installed: 0, 'not-subscribed': 0, subscribed: 0, unknown: 0 };
	for (const item of items) {
		counts[getModsBrowserItemState(item)] += 1;
	}
	return { ...counts, total: items.length };
}

function matchesModsBrowserQuery(item: ModsBrowserItem, normalizedQuery: string): boolean {
	if (!normalizedQuery) {
		return true;
	}
	return [item.title, item.authorName ?? '', item.workshopId, item.description, ...item.tags].some((value) =>
		value.toLowerCase().includes(normalizedQuery)
	);
}

export function filterModsBrowserItems(items: readonly ModsBrowserItem[], filter: ModsBrowserItemFilter): ModsBrowserItem[] {
	const normalizedQuery = filter.query.trim().toLowerCase();
	const normalizedTag = filter.tag?.trim().toLowerCase();
	return items.filter((item) => {
		if (filter.state !== 'all' && getModsBrowserItemState(item) !== filter.state) {
			return false;
		}
		if (normalizedTag && !item.tags.some((tag) => tag.toLowerCase() === normalizedTag)) {
			return false;
		}
		return matchesModsBrowserQuery(item, normalizedQuery);
	});
}

const MODS_BROWSER_STATE_SORT_RANK: Record<ModsBrowserItemState, number> = {
	installed: 0,
	subscribed: 1,
	'not-subscribed': 2,
	unknown: 3
};

function compareWorkshopIds(left: string, right: string): number {
	try {
		const leftId = BigInt(left);
		const rightId = BigInt(right);
		return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
	} catch {
		return left.localeCompare(right);
	}
}

const MODS_BROWSER_COMPARATORS: Record<ModsBrowserSortKey, (left: ModsBrowserItem, right: ModsBrowserItem) => number> = {
	author: (left, right) => (left.authorName ?? '').localeCompare(right.authorName ?? ''),
	dependencies: (left, right) => left.dependencyIds.length - right.dependencyIds.length,
	size: (left, right) => left.fileSize - right.fileSize,
	status: (left, right) =>
		MODS_BROWSER_STATE_SORT_RANK[getModsBrowserItemState(left)] - MODS_BROWSER_STATE_SORT_RANK[getModsBrowserItemState(right)],
	tags: (left, right) => left.tags.join(', ').localeCompare(right.tags.join(', ')),
	title: (left, right) => left.title.localeCompare(right.title),
	updated: (left, right) => left.timeUpdated - right.timeUpdated
};

function compareModsBrowserItems(left: ModsBrowserItem, right: ModsBrowserItem, sortKey: ModsBrowserSortKey): number {
	return MODS_BROWSER_COMPARATORS[sortKey](left, right);
}

export function sortModsBrowserItems(
	items: readonly ModsBrowserItem[],
	sortKey: ModsBrowserSortKey,
	sortDirection: ModsBrowserSortDirection
): ModsBrowserItem[] {
	const direction = sortDirection === 'ascend' ? 1 : -1;
	return items.toSorted((left, right) => {
		const primary = compareModsBrowserItems(left, right, sortKey);
		if (primary !== 0) {
			return primary * direction;
		}
		const titleOrder = left.title.localeCompare(right.title);
		return titleOrder !== 0 ? titleOrder : compareWorkshopIds(left.workshopId, right.workshopId);
	});
}
