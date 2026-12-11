import { type DisplayModData, getCorpDisplayName, getCorpType } from 'model';

function getCanonicalCollectionTagLabel(tag: string) {
	const corp = getCorpType(tag);
	return corp ? getCorpDisplayName(corp) : tag.trim();
}

function hasControlCharacters(value: string) {
	for (const ch of value) {
		const code = ch.charCodeAt(0);
		if (code <= 0x1f || code === 0x7f) {
			return true;
		}
	}
	return false;
}

export function getAllCollectionTags(record: DisplayModData) {
	const tags = new Map<string, string>();
	[...(record.tags || []), ...(record.overrides?.tags || [])].forEach((tag) => {
		const trimmedTag = tag.trim();
		if (!trimmedTag || trimmedTag.toLowerCase() === 'mods' || hasControlCharacters(trimmedTag)) {
			return;
		}

		const label = getCanonicalCollectionTagLabel(trimmedTag);
		const normalizedLabel = label.toLowerCase();
		if (label && !tags.has(normalizedLabel)) {
			tags.set(normalizedLabel, label);
		}
	});
	return [...tags.values()];
}

export function getCollectionTagSearchTexts(record: DisplayModData) {
	const searchTexts = new Set<string>();
	getAllCollectionTags(record).forEach((label) => {
		searchTexts.add(label);
		const corp = getCorpType(label);
		if (corp) {
			searchTexts.add(corp.toString());
		}
	});
	return [...searchTexts];
}
