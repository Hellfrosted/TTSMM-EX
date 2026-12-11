export const MODS_BROWSER_COLUMN_KEYS = ['preview', 'title', 'author', 'status', 'tags', 'updated', 'size', 'dependencies'] as const;

export type ModsBrowserColumnKey = (typeof MODS_BROWSER_COLUMN_KEYS)[number];

export interface ModsBrowserViewConfig {
	columnOrder?: ModsBrowserColumnKey[];
	columnActiveConfig?: Partial<Record<ModsBrowserColumnKey, boolean>>;
	columnWidthConfig?: Partial<Record<ModsBrowserColumnKey, number>>;
	smallRows?: boolean;
}
