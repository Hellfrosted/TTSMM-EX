import { describe, expect, it } from 'vite-plus/test';
import { compareModDataDisplayId, compareModDataDisplayName, type DisplayModData, MainColumnTitles, ModType } from '../../model';
import {
	createMainCollectionTableModel,
	getMainCollectionDefaultSortState,
	sortMainCollectionRows
} from '../../renderer/components/collections/main-collection-table-model';

function displayRow(uid: string, id: string, workshopID?: bigint): DisplayModData {
	return { uid, id, type: ModType.WORKSHOP, workshopID };
}

const sortableColumns = [
	{ title: MainColumnTitles.NAME, sorter: compareModDataDisplayName },
	{ title: MainColumnTitles.ID, sorter: compareModDataDisplayId }
];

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

	it('sorts main collection rows ascending and descending by column sorter', () => {
		const rows = [displayRow('workshop:3', 'charlie'), displayRow('workshop:1', 'alpha'), displayRow('workshop:2', 'bravo')];

		expect(
			sortMainCollectionRows(rows, sortableColumns, { columnTitle: MainColumnTitles.NAME, order: 'ascend' }).map((row) => row.uid)
		).toEqual(['workshop:1', 'workshop:2', 'workshop:3']);
		expect(
			sortMainCollectionRows(rows, sortableColumns, { columnTitle: MainColumnTitles.NAME, order: 'descend' }).map((row) => row.uid)
		).toEqual(['workshop:3', 'workshop:2', 'workshop:1']);
	});

	it('keeps equal sort keys in their original relative order in both directions', () => {
		const rows = [displayRow('workshop:1', 'same'), displayRow('workshop:2', 'aaa'), displayRow('workshop:3', 'same')];

		expect(
			sortMainCollectionRows(rows, sortableColumns, { columnTitle: MainColumnTitles.NAME, order: 'ascend' }).map((row) => row.uid)
		).toEqual(['workshop:2', 'workshop:1', 'workshop:3']);
		expect(
			sortMainCollectionRows(rows, sortableColumns, { columnTitle: MainColumnTitles.NAME, order: 'descend' }).map((row) => row.uid)
		).toEqual(['workshop:1', 'workshop:3', 'workshop:2']);
	});

	it('re-sorts by display id when a row loses its workshop id mode', () => {
		const mutated = displayRow('workshop:123', 'zzz', 123n);
		const other = displayRow('workshop:45', 'other', 45n);
		const rows = [other, mutated];

		// Both rows have a workshopID, so ids compare numerically: 45 < 123.
		expect(
			sortMainCollectionRows(rows, sortableColumns, { columnTitle: MainColumnTitles.ID, order: 'ascend' }).map((row) => row.uid)
		).toEqual(['workshop:45', 'workshop:123']);

		// Same display id ('123'), but no longer in workshopID mode: the other
		// row keeps its workshopID, so ids now compare lexically ('123' < '45').
		mutated.workshopID = undefined;
		mutated.id = '123';
		expect(
			sortMainCollectionRows(rows, sortableColumns, { columnTitle: MainColumnTitles.ID, order: 'ascend' }).map((row) => row.uid)
		).toEqual(['workshop:123', 'workshop:45']);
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
