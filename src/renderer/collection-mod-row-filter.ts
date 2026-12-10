import { type DisplayModData, getModDataDisplayId, getModDataDisplayName, type ModData, type SessionMods } from 'model';
import { getCollectionRows } from './collection-mod-row-source';
import { getAllCollectionTags, getCollectionTagSearchTexts } from './collection-tags';

interface CachedRowFilterData {
	name: string | undefined;
	id: string | null;
	uid: string;
	type: ModData['type'];
	workshopID: bigint | undefined;
	tags: string[] | undefined;
	authors: string[] | undefined;
	overrides: ModData['overrides'];
	displayNameLower: string | null;
	displayIdLower: string | null;
	uidLower: string;
	typeLower: string;
	authorsLower: string[];
	tagSearchTextsLower: string[];
	tagsLowerSet: Set<string>;
}

// Rows keep their identity between keystrokes (SessionMods updates clone rows;
// hydrate only replaces `overrides`), so the expensive per-row derivations —
// lowercased fields and tag search texts — are cached per row object and
// validated against the source fields/identities on every use.
const rowFilterCache = new WeakMap<ModData, CachedRowFilterData>();

function getRowFilterData(row: ModData): CachedRowFilterData {
	const cached = rowFilterCache.get(row);
	if (
		cached &&
		cached.name === row.name &&
		cached.id === row.id &&
		cached.uid === row.uid &&
		cached.type === row.type &&
		cached.workshopID === row.workshopID &&
		cached.tags === row.tags &&
		cached.authors === row.authors &&
		cached.overrides === row.overrides
	) {
		return cached;
	}

	const displayName = getModDataDisplayName(row);
	const displayId = getModDataDisplayId(row);
	const data: CachedRowFilterData = {
		name: row.name,
		id: row.id,
		uid: row.uid,
		type: row.type,
		workshopID: row.workshopID,
		tags: row.tags,
		authors: row.authors,
		overrides: row.overrides,
		displayNameLower: displayName?.toLowerCase() ?? null,
		displayIdLower: displayId?.toLowerCase() ?? null,
		uidLower: row.uid.toLowerCase(),
		typeLower: row.type.toLowerCase(),
		authorsLower: (row.authors ?? []).map((author) => author.toLowerCase()),
		tagSearchTextsLower: getCollectionTagSearchTexts(row as DisplayModData).map((text) => text.toLowerCase()),
		tagsLowerSet: new Set(getAllCollectionTags(row as DisplayModData).map((tag) => tag.toLowerCase()))
	};
	rowFilterCache.set(row, data);
	return data;
}

function rowMatchesSearch(row: ModData, normalizedSearch: string) {
	const data = getRowFilterData(row);
	if (data.displayNameLower !== null && data.displayNameLower.includes(normalizedSearch)) {
		return true;
	}
	if (data.displayIdLower !== null && data.displayIdLower.includes(normalizedSearch)) {
		return true;
	}
	if (data.uidLower.includes(normalizedSearch)) {
		return true;
	}
	if (data.typeLower.includes(normalizedSearch)) {
		return true;
	}
	if (data.authorsLower.some((author) => author.includes(normalizedSearch))) {
		return true;
	}

	return data.tagSearchTextsLower.some((text) => text.includes(normalizedSearch));
}

export function getCollectionRowFilterTags(row: ModData) {
	return getAllCollectionTags(row as DisplayModData);
}

export function filterCollectionRowsByTags(rows: ModData[], selectedTags: readonly string[]): ModData[] {
	if (selectedTags.length === 0) {
		return rows;
	}

	const normalizedTags = selectedTags.map((tag) => tag.toLowerCase());
	return rows.filter((row) => {
		const rowTags = getRowFilterData(row).tagsLowerSet;
		return normalizedTags.every((tag) => rowTags.has(tag));
	});
}

export function filterCollectionRows(rows: ModData[], searchString: string | undefined): ModData[] {
	if (!searchString) {
		return rows;
	}

	const normalizedSearch = searchString.toLowerCase();
	return rows.filter((row) => rowMatchesSearch(row, normalizedSearch));
}

export function getVisibleCollectionRows(session: SessionMods, searchString: string | undefined): ModData[] {
	return filterCollectionRows(getCollectionRows(session), searchString);
}
