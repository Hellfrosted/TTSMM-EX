const WINDOWS_RESERVED_COLLECTION_NAMES = new Set([
	'CON',
	'PRN',
	'AUX',
	'NUL',
	'COM1',
	'COM2',
	'COM3',
	'COM4',
	'COM5',
	'COM6',
	'COM7',
	'COM8',
	'COM9',
	'LPT1',
	'LPT2',
	'LPT3',
	'LPT4',
	'LPT5',
	'LPT6',
	'LPT7',
	'LPT8',
	'LPT9'
]);

const INVALID_COLLECTION_NAME_PATTERN = /[<>:"/\\|?*]/;

export function validateCollectionName(name: string): string | undefined {
	if (name.trim().length === 0) {
		return 'Collection name cannot be empty';
	}

	if (name !== name.trim()) {
		return 'Collection name cannot start or end with whitespace';
	}

	if (name === '.' || name === '..') {
		return 'Collection name cannot be a relative path';
	}

	if (name.endsWith('.') || name.endsWith(' ')) {
		return 'Collection name cannot end with a dot or space';
	}

	let hasControlCharacter = false;
	for (let index = 0; index < name.length; index += 1) {
		if (name.charCodeAt(index) < 32) {
			hasControlCharacter = true;
			break;
		}
	}

	if (INVALID_COLLECTION_NAME_PATTERN.test(name) || hasControlCharacter) {
		return 'Collection name cannot contain path separators or reserved characters';
	}

	const reservedNameCandidate = name
		.split('.')[0]
		?.replace(/[ .]+$/g, '')
		.toUpperCase();
	if (reservedNameCandidate && WINDOWS_RESERVED_COLLECTION_NAMES.has(reservedNameCandidate)) {
		return 'Collection name cannot use a reserved Windows device name';
	}

	return undefined;
}

export function isValidCollectionName(name: string): boolean {
	return validateCollectionName(name) === undefined;
}

export function getCollectionNameComparisonKey(name: string): string {
	return name.toLowerCase();
}

export function collectionNamesEqual(left: string, right: string): boolean {
	return getCollectionNameComparisonKey(left) === getCollectionNameComparisonKey(right);
}
