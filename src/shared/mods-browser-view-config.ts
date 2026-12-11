import { MODS_BROWSER_COLUMN_KEYS, type ModsBrowserColumnKey, type ModsBrowserViewConfig } from 'model/ModsBrowserView';
import { normalizeTableViewConfig } from './view-config';

const MIN_WIDTHS: Record<ModsBrowserColumnKey, number> = {
	preview: 96,
	title: 220,
	author: 140,
	status: 140,
	tags: 160,
	updated: 150,
	size: 110,
	dependencies: 140
};

export function normalizeModsBrowserViewConfig(config: unknown): ModsBrowserViewConfig {
	return normalizeTableViewConfig(config, MODS_BROWSER_COLUMN_KEYS, {
		normalizeWidth: (column, width) => Math.max(MIN_WIDTHS[column], Math.round(width)),
		preserveFalseSmallRows: true
	});
}
