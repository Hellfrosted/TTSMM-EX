import { describe, expect, it } from 'vite-plus/test';
import { compareModDataDisplayName, MainColumnTitles } from '../../model';
import {
	createMainCollectionTableModel,
	getMainCollectionDefaultSortState
} from '../../renderer/components/collections/main-collection-table-model';

describe('main-collection-table-model', () => {
	it('returns the default active columns with no hidden columns', () => {
		const model = createMainCollectionTableModel({});

		expect(model.manuallyActiveColumnTitles).toEqual([
			'Type',
			'Name',
			'Authors',
			'State',
			'ID',
			'Size',
			'Last Update',
			'Workshop Update',
			'Date Added',
			'Tags'
		]);
		expect(model.activeColumnTitles).toEqual([
			'Type',
			'Name',
			'Authors',
			'State',
			'ID',
			'Size',
			'Last Update',
			'Workshop Update',
			'Date Added',
			'Tags'
		]);
		expect(model.hiddenColumnTitles).toEqual([]);
	});

	it('applies configured order and manual visibility before responsive width rules', () => {
		const model = createMainCollectionTableModel({
			config: {
				columnOrder: [MainColumnTitles.ID, MainColumnTitles.NAME],
				columnActiveConfig: {
					[MainColumnTitles.AUTHORS]: false
				}
			},
			availableTableWidth: 900
		});

		expect(model.manuallyActiveColumnTitles.slice(0, 2)).toEqual([MainColumnTitles.ID, MainColumnTitles.NAME]);
		expect(model.manuallyActiveColumnTitles).not.toContain(MainColumnTitles.AUTHORS);
		expect(model.hiddenColumnTitles).toEqual([MainColumnTitles.AUTHORS]);
		expect(model.activeColumnTitles).toEqual([MainColumnTitles.ID, MainColumnTitles.NAME, MainColumnTitles.TYPE, MainColumnTitles.STATE]);
	});

	it('resolves configured and auto column widths with the visible table model', () => {
		const model = createMainCollectionTableModel({
			config: {
				columnWidthConfig: {
					[MainColumnTitles.NAME]: 320
				}
			},
			autoColumnWidths: {
				[MainColumnTitles.NAME]: 500,
				[MainColumnTitles.ID]: 20
			},
			availableTableWidth: 640
		});

		expect(model.resolvedColumnWidths[MainColumnTitles.NAME]).toBe(354);
		expect(model.resolvedColumnWidths[MainColumnTitles.ID]).toBe(138);
		expect(Object.keys(model.resolvedColumnWidths)).toEqual([MainColumnTitles.TYPE, MainColumnTitles.NAME, MainColumnTitles.ID]);
	});

	it('keeps valid sort state and falls back to the name column when needed', () => {
		const columns = [{ title: MainColumnTitles.NAME, sorter: compareModDataDisplayName }, { title: MainColumnTitles.ID }];
		const validSortState = { columnTitle: MainColumnTitles.NAME, order: 'descend' as const };

		expect(getMainCollectionDefaultSortState(columns, validSortState)).toBe(validSortState);
		expect(
			getMainCollectionDefaultSortState(columns, {
				columnTitle: MainColumnTitles.ID,
				order: 'ascend'
			})
		).toEqual({
			columnTitle: MainColumnTitles.NAME,
			order: 'ascend'
		});
	});
});
