import path from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { normalizePathValue, parseSteamLibraryFolders } from '../../main/path-utils';

describe('path normalization', () => {
	it('preserves network paths supplied by the user', () => {
		const networkPath = String.raw`\\server\share\Steam`;
		expect(normalizePathValue(networkPath)).toBe('\\\\server\\share\\Steam');
	});

	it('decodes escaped backslashes in Steam library folders', () => {
		const networkPath = String.raw`\\server\share\Steam`;
		const escaped = networkPath.replace(/\\/g, '\\\\');
		expect(parseSteamLibraryFolders(`"path" "${escaped}"`)).toEqual([path.normalize(networkPath)]);
	});
});
