import { describe, expect, it } from 'vite-plus/test';
import { type MainCollectionConfig, MainColumnTitles } from '../../model';
import { getResolvedMainColumnMinWidth } from '../../shared/main-collection-view-config';
import {
	DEFAULT_SELECTION_COLUMN_WIDTH,
	getColumnWidths,
	getMainCollectionAvailableTableWidth
} from '../../renderer/components/collections/main-collection-table-layout';

describe('main-collection-table-layout', () => {
	it('keeps headers readable and fills the viewport with flexible columns', () => {
		const autoColumnWidths: Record<string, number> = {
			[MainColumnTitles.TYPE]: 65,
			[MainColumnTitles.NAME]: 300,
			[MainColumnTitles.AUTHORS]: 24,
			[MainColumnTitles.STATE]: 28,
			[MainColumnTitles.ID]: 20,
			[MainColumnTitles.SIZE]: 16,
			[MainColumnTitles.LAST_UPDATE]: 130,
			[MainColumnTitles.LAST_WORKSHOP_UPDATE]: 130,
			[MainColumnTitles.DATE_ADDED]: 130,
			[MainColumnTitles.TAGS]: 200
		};

		const widths = getColumnWidths(undefined, autoColumnWidths, 1400);
		const totalWidth = Object.values(widths).reduce((sum, width) => sum + width, DEFAULT_SELECTION_COLUMN_WIDTH);
		expect(widths[MainColumnTitles.AUTHORS]).toBeGreaterThan(40);
		expect(widths[MainColumnTitles.NAME]).toBeGreaterThan(300);
		expect(widths[MainColumnTitles.TAGS]).toBeGreaterThan(200);
		expect(widths[MainColumnTitles.ID]).toBeGreaterThan(50);
		expect(widths[MainColumnTitles.SIZE]).toBeGreaterThan(66);
		expect(widths[MainColumnTitles.TAGS] - 200).toBeGreaterThan(widths[MainColumnTitles.SIZE] - 66);
		expect(totalWidth).toBe(1400);
	});

	it('uses a saved Name width instead of auto measurement', () => {
		const config: MainCollectionConfig = {
			columnWidthConfig: {
				[MainColumnTitles.NAME]: 320
			}
		};
		const autoColumnWidths: Record<string, number> = {
			[MainColumnTitles.TYPE]: 65,
			[MainColumnTitles.NAME]: 300,
			[MainColumnTitles.AUTHORS]: 64,
			[MainColumnTitles.STATE]: 64,
			[MainColumnTitles.ID]: 52,
			[MainColumnTitles.SIZE]: 52,
			[MainColumnTitles.LAST_UPDATE]: 130,
			[MainColumnTitles.LAST_WORKSHOP_UPDATE]: 130,
			[MainColumnTitles.DATE_ADDED]: 130,
			[MainColumnTitles.TAGS]: 200
		};

		const widths = getColumnWidths(config, autoColumnWidths, 1400);
		const totalWidth = Object.values(widths).reduce((sum, width) => sum + width, DEFAULT_SELECTION_COLUMN_WIDTH);
		expect(widths[MainColumnTitles.NAME]).toBeGreaterThanOrEqual(320);
		expect(totalWidth).toBe(1400);
	});

	it('uses tighter fallback widths when auto measurement is unavailable', () => {
		const widths = getColumnWidths(undefined, {}, 0);

		// Fallback widths are design constants; only the readable-minimum
		// guarantee (every column at least its resolved minimum) is guarded.
		for (const column of Object.values(MainColumnTitles)) {
			expect(widths[column]).toBeGreaterThanOrEqual(getResolvedMainColumnMinWidth(column));
		}
	});

	it('drops low-priority columns first when the available table width is narrow', () => {
		const autoColumnWidths: Record<string, number> = {
			[MainColumnTitles.TYPE]: 65,
			[MainColumnTitles.NAME]: 300,
			[MainColumnTitles.AUTHORS]: 80,
			[MainColumnTitles.STATE]: 120,
			[MainColumnTitles.ID]: 52,
			[MainColumnTitles.SIZE]: 52,
			[MainColumnTitles.LAST_UPDATE]: 130,
			[MainColumnTitles.LAST_WORKSHOP_UPDATE]: 130,
			[MainColumnTitles.DATE_ADDED]: 130,
			[MainColumnTitles.TAGS]: 200
		};

		const widths = getColumnWidths(undefined, autoColumnWidths, 900);

		expect(widths[MainColumnTitles.TYPE]).toBeGreaterThanOrEqual(65);
		expect(widths[MainColumnTitles.NAME]).toBeGreaterThanOrEqual(300);
		expect(widths[MainColumnTitles.AUTHORS]).toBeGreaterThanOrEqual(80);
		expect(widths[MainColumnTitles.STATE]).toBeGreaterThanOrEqual(120);
		expect(widths[MainColumnTitles.ID]).toBeGreaterThanOrEqual(52);
		expect(widths[MainColumnTitles.SIZE]).toBeUndefined();
		expect(widths[MainColumnTitles.LAST_UPDATE]).toBeUndefined();
		expect(widths[MainColumnTitles.LAST_WORKSHOP_UPDATE]).toBeUndefined();
		expect(widths[MainColumnTitles.DATE_ADDED]).toBeUndefined();
		expect(widths[MainColumnTitles.TAGS]).toBeUndefined();
	});

	it('fills viewport width even when configured widths are narrow', () => {
		const widths = getColumnWidths({ columnWidthConfig: { [MainColumnTitles.NAME]: 180 } }, {}, 900);
		const totalWidth = Object.values(widths).reduce((sum, width) => sum + width, DEFAULT_SELECTION_COLUMN_WIDTH);

		expect(widths[MainColumnTitles.NAME]).toBeGreaterThanOrEqual(180);
		expect(totalWidth).toBe(900);
	});

	it('measures the collection table content width without root padding', () => {
		const tableRoot = document.createElement('div');
		tableRoot.style.cssText = 'padding-left: 8px; padding-right: 8px;';
		// jsdom 31 resolves getComputedStyle only for elements in the document tree.
		document.body.appendChild(tableRoot);
		Object.defineProperty(tableRoot, 'clientWidth', { configurable: true, value: 916 });

		expect(getMainCollectionAvailableTableWidth(tableRoot)).toBe(900);
		expect(getMainCollectionAvailableTableWidth(tableRoot, 884)).toBe(884);
	});
});
