import { describe, expect, it } from 'vite-plus/test';
import {
	BlockLookupColumnTitles,
	type BlockLookupViewConfig,
	type MainCollectionConfig,
	MainColumnTitles,
	POPULATION_POOL_COLUMN_KEYS,
	type PopulationPoolViewConfig
} from '../../model';
import { blockLookupColumnsToConfig, getConfiguredBlockLookupColumns } from '../../renderer/block-lookup-column-config';
import type { BlockLookupColumnConfig } from '../../renderer/block-lookup-column-definitions';
import {
	createBlockLookupTableOptionsDraft,
	getBlockLookupDraftColumnStates,
	setBlockLookupDraftColumnVisibility,
	setBlockLookupDraftColumnWidth
} from '../../renderer/block-lookup-draft-config';
import { moveMainCollectionColumn } from '../../renderer/main-view-config-columns';
import { setMainCollectionDetailsOverlaySize } from '../../renderer/main-view-config-size';
import { normalizeBlockLookupViewConfig } from '../../shared/block-lookup-view-config';
import { normalizeMainCollectionConfig } from '../../shared/main-collection-view-config';
import { normalizePopulationPoolViewConfig } from '../../shared/population-pool-view-config';

function createDefaultBlockLookupColumns(): BlockLookupColumnConfig[] {
	return [
		{
			key: 'preview',
			title: BlockLookupColumnTitles.PREVIEW,
			visible: true,
			defaultWidth: 92,
			minWidth: 76
		},
		{
			key: 'blockName',
			title: BlockLookupColumnTitles.BLOCK,
			visible: true,
			defaultWidth: 200,
			minWidth: 96
		},
		{
			key: 'spawnCommand',
			title: BlockLookupColumnTitles.SPAWN_COMMAND,
			visible: true,
			defaultWidth: 320,
			minWidth: 140
		},
		{
			key: 'internalName',
			title: BlockLookupColumnTitles.INTERNAL_NAME,
			visible: true,
			defaultWidth: 220,
			minWidth: 136
		},
		{
			key: 'modTitle',
			title: BlockLookupColumnTitles.MOD,
			visible: true,
			defaultWidth: 176,
			minWidth: 96
		}
	];
}

describe('view-config-persistence', () => {
	it('normalizes main collection config by dropping unknown columns and clamping widths', () => {
		const config: MainCollectionConfig = {
			smallRows: false,
			columnActiveConfig: {
				[MainColumnTitles.NAME]: false,
				Legacy: false
			},
			columnWidthConfig: {
				[MainColumnTitles.NAME]: 10,
				[MainColumnTitles.LAST_WORKSHOP_UPDATE]: 10,
				Legacy: 999
			},
			columnOrder: ['Legacy', MainColumnTitles.ID, MainColumnTitles.ID, MainColumnTitles.NAME],
			detailsOverlayWidth: 111,
			detailsOverlayHeight: 99
		};

		expect(normalizeMainCollectionConfig(config)).toEqual({
			columnActiveConfig: {
				[MainColumnTitles.NAME]: false
			},
			columnWidthConfig: {
				[MainColumnTitles.NAME]: 144,
				[MainColumnTitles.LAST_WORKSHOP_UPDATE]: 154
			},
			columnOrder: [MainColumnTitles.ID, MainColumnTitles.NAME],
			detailsOverlayWidth: 360,
			detailsOverlayHeight: 220
		});
	});

	it('keeps either Name or ID visible in normalized main collection config', () => {
		expect(
			normalizeMainCollectionConfig({
				columnActiveConfig: {
					[MainColumnTitles.NAME]: false,
					[MainColumnTitles.ID]: false,
					[MainColumnTitles.TAGS]: false
				}
			})
		).toEqual({
			columnActiveConfig: {
				[MainColumnTitles.ID]: false,
				[MainColumnTitles.TAGS]: false
			}
		});
	});

	it('updates and clears main collection details overlay sizes', () => {
		const config = {
			closeOnLaunch: false,
			language: 'en',
			gameExec: '',
			workshopID: 0n,
			logsDir: '',
			steamMaxConcurrency: 4,
			currentPath: '/',
			viewConfigs: {
				main: {
					detailsOverlayWidth: 480,
					detailsOverlayHeight: 260
				}
			},
			ignoredValidationErrors: new Map(),
			userOverrides: new Map()
		};

		expect(setMainCollectionDetailsOverlaySize(config, 'side', 128)?.viewConfigs.main).toMatchObject({
			detailsOverlayWidth: 360,
			detailsOverlayHeight: 260
		});
		expect(setMainCollectionDetailsOverlaySize(config, 'bottom', 300)?.viewConfigs.main).toMatchObject({
			detailsOverlayWidth: 480,
			detailsOverlayHeight: 300
		});
		expect(setMainCollectionDetailsOverlaySize(config, 'side', undefined)?.viewConfigs.main).toEqual({
			detailsOverlayHeight: 260
		});
	});

	it('rejects non-finite main collection details overlay sizes', () => {
		expect(
			normalizeMainCollectionConfig({
				detailsOverlayWidth: Number.POSITIVE_INFINITY,
				detailsOverlayHeight: Number.NaN
			})
		).toEqual({});

		const config = {
			closeOnLaunch: false,
			language: 'en',
			gameExec: '',
			workshopID: 0n,
			logsDir: '',
			steamMaxConcurrency: 4,
			currentPath: '/',
			viewConfigs: {
				main: {
					detailsOverlayWidth: 480,
					detailsOverlayHeight: 260
				}
			},
			ignoredValidationErrors: new Map(),
			userOverrides: new Map()
		};

		expect(setMainCollectionDetailsOverlaySize(config, 'side', Number.POSITIVE_INFINITY)?.viewConfigs.main).toEqual({
			detailsOverlayHeight: 260
		});
		expect(setMainCollectionDetailsOverlaySize(config, 'bottom', Number.NaN)?.viewConfigs.main).toEqual({
			detailsOverlayWidth: 480
		});
	});

	it('omits default main collection column order after moving back to default', () => {
		const nextConfig = moveMainCollectionColumn(
			{
				closeOnLaunch: false,
				language: 'en',
				gameExec: '',
				workshopID: 0n,
				logsDir: '',
				steamMaxConcurrency: 4,
				currentPath: '/',
				viewConfigs: {
					main: {
						columnOrder: [MainColumnTitles.NAME, MainColumnTitles.TYPE]
					}
				},
				ignoredValidationErrors: new Map(),
				userOverrides: new Map()
			},
			MainColumnTitles.NAME,
			MainColumnTitles.TYPE
		);

		expect(nextConfig?.viewConfigs.main?.columnOrder).toBeUndefined();
	});

	it('normalizes block lookup config from persisted values', () => {
		const config: BlockLookupViewConfig = {
			smallRows: true,
			columnActiveConfig: {
				blockName: false,
				Legacy: false
			},
			columnWidthConfig: {
				blockName: 10,
				preview: 92,
				Legacy: 999
			},
			columnOrder: ['Legacy', 'source', 'blockId', 'internalName', 'blockName']
		};

		const columns = getConfiguredBlockLookupColumns(config);

		expect(normalizeBlockLookupViewConfig(config)).toEqual({
			smallRows: true,
			columnActiveConfig: {
				blockName: false
			},
			columnWidthConfig: {
				blockName: 96
			},
			columnOrder: ['internalName', 'blockName']
		});
		expect(columns.map((column) => column.title)).toEqual([
			BlockLookupColumnTitles.INTERNAL_NAME,
			BlockLookupColumnTitles.BLOCK,
			BlockLookupColumnTitles.PREVIEW,
			BlockLookupColumnTitles.SPAWN_COMMAND,
			BlockLookupColumnTitles.MOD
		]);
		expect(columns.find((column) => column.title === BlockLookupColumnTitles.BLOCK)).toMatchObject({
			visible: false,
			width: 96
		});
	});

	it('uses stable persisted keys in the default block lookup column order', () => {
		expect(getConfiguredBlockLookupColumns().map((column) => column.key)).toEqual([
			'preview',
			'blockName',
			'spawnCommand',
			'internalName',
			'modTitle'
		]);
	});

	it('omits default block lookup config fields', () => {
		expect(blockLookupColumnsToConfig(createDefaultBlockLookupColumns())).toEqual({});
	});

	it('omits default-equivalent block lookup widths', () => {
		const columns = createDefaultBlockLookupColumns().map((column) => ({
			...column,
			width: column.defaultWidth
		}));

		expect(blockLookupColumnsToConfig(columns).columnWidthConfig).toBeUndefined();
	});

	it('updates block lookup draft visibility without hiding the final visible column', () => {
		const columns = getConfiguredBlockLookupColumns().map((column) => ({
			...column,
			visible: column.title === BlockLookupColumnTitles.BLOCK
		}));

		expect(setBlockLookupDraftColumnVisibility(columns, 'blockName', false)).toBe(columns);
		expect(
			setBlockLookupDraftColumnVisibility(columns, 'spawnCommand', true).find((column) => column.key === 'spawnCommand')
		).toMatchObject({
			visible: true
		});
	});

	it('creates block lookup table option drafts from persisted config', () => {
		const draft = createBlockLookupTableOptionsDraft({
			smallRows: true,
			columnActiveConfig: {
				blockName: false
			}
		});

		expect(draft.smallRows).toBe(true);
		expect(draft.columns.find((column) => column.title === BlockLookupColumnTitles.BLOCK)).toMatchObject({
			visible: false
		});
	});

	it('marks only the final visible block lookup draft column as not hideable', () => {
		const columns = getConfiguredBlockLookupColumns().map((column) => ({
			...column,
			visible: column.title === BlockLookupColumnTitles.BLOCK
		}));

		expect(getBlockLookupDraftColumnStates(columns).flatMap((state) => (state.cannotHide ? [state.column.title] : []))).toEqual([
			BlockLookupColumnTitles.BLOCK
		]);
	});

	it('updates and clears block lookup draft widths', () => {
		const columns = getConfiguredBlockLookupColumns({
			columnWidthConfig: {
				blockName: 220
			}
		});

		expect(setBlockLookupDraftColumnWidth(columns, 'blockName', 42).find((column) => column.key === 'blockName')).toMatchObject({
			width: 96
		});
		expect(setBlockLookupDraftColumnWidth(columns, 'blockName', undefined).find((column) => column.key === 'blockName')).not.toHaveProperty(
			'width'
		);
	});

	it('normalizes Population Pool config from persisted values', () => {
		const config = {
			smallRows: true,
			columnActiveConfig: {
				name: false,
				Legacy: false
			},
			columnWidthConfig: {
				name: 10,
				path: 100,
				Legacy: 999
			},
			columnOrder: ['Legacy', 'path', 'name', 'name', 'status']
		} as unknown as PopulationPoolViewConfig;

		expect(normalizePopulationPoolViewConfig(config)).toEqual({
			smallRows: true,
			columnActiveConfig: {
				name: false
			},
			columnWidthConfig: {
				name: 160,
				path: 220
			},
			columnOrder: ['path', 'name', 'status']
		});
	});

	it('preserves each workspace’s persisted defaults and rejects invalid table values', () => {
		expect(
			normalizeMainCollectionConfig({
				smallRows: false,
				columnWidthConfig: { Name: 288, ID: Number.NaN }
			})
		).toEqual({});
		expect(
			normalizeBlockLookupViewConfig({
				smallRows: false,
				columnWidthConfig: { preview: 92, blockName: Number.POSITIVE_INFINITY }
			})
		).toEqual({});
		const pool = normalizePopulationPoolViewConfig({
			smallRows: false,
			columnWidthConfig: { name: 260, path: Number.NaN },
			columnOrder: [...POPULATION_POOL_COLUMN_KEYS]
		});
		expect(pool).toEqual({ smallRows: false, columnWidthConfig: { name: 260 } });
		expect(normalizePopulationPoolViewConfig(pool)).toEqual(pool);
	});
});
