import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { MainColumnTitles } from '../../model';
import type { MainSortState } from '../../renderer/state/main-collection-table-store';
import {
	canSetMainColumnVisibility,
	getNextMainCollectionSortState,
	MainCollectionVirtualHeaderRow,
	ResizableHeaderCell
} from '../../renderer/components/collections/main-collection-header';

afterEach(() => {
	cleanup();
});

describe('main-collection-header', () => {
	it('cycles sorted columns without an unsorted state', () => {
		expect(getNextMainCollectionSortState({ columnTitle: 'Name', order: 'ascend' }, 'Size')).toEqual({
			columnTitle: 'Size',
			order: 'ascend'
		});
		expect(getNextMainCollectionSortState({ columnTitle: 'Size', order: 'ascend' }, 'Size')).toEqual({
			columnTitle: 'Size',
			order: 'descend'
		});
		expect(getNextMainCollectionSortState({ columnTitle: 'Size', order: 'descend' }, 'Size')).toEqual({
			columnTitle: 'Size',
			order: 'ascend'
		});
	});

	it('keeps either ID or Name visible when hiding main columns', () => {
		expect(canSetMainColumnVisibility(MainColumnTitles.ID, false, { [MainColumnTitles.NAME]: false })).toBe(false);
		expect(canSetMainColumnVisibility(MainColumnTitles.NAME, false, { [MainColumnTitles.ID]: false })).toBe(false);
		expect(canSetMainColumnVisibility(MainColumnTitles.TAGS, false, { [MainColumnTitles.ID]: false })).toBe(true);
		expect(canSetMainColumnVisibility(MainColumnTitles.ID, true, { [MainColumnTitles.NAME]: false })).toBe(true);
	});

	it('renders sortable header cells and dispatches sort updates', () => {
		const onSortStateChange = vi.fn<(nextSortState: MainSortState | ((currentSortState: MainSortState) => MainSortState)) => void>();
		render(
			<table>
				<thead>
					<MainCollectionVirtualHeaderRow
						columns={[{ title: 'Name', width: 180, sorter: vi.fn<() => void>() }]}
						selectionControl={<input type="checkbox" aria-label="select visible rows" />}
						sortState={{ columnTitle: 'Name', order: 'ascend' }}
						sortedRowsCount={3}
						getHeaderCellProps={(column) => ({
							'data-column-title': column.title,
							width: column.width
						})}
						isColumnSortable={(column) => !!column.sorter}
						onSortStateChange={onSortStateChange}
					/>
				</thead>
			</table>
		);

		fireEvent.click(screen.getByRole('button', { name: /Name/ }));

		expect(screen.getByRole('columnheader', { name: /Name/ })).toHaveAttribute('aria-sort', 'ascending');
		expect(screen.getByRole('columnheader', { name: /Name/ })).toHaveStyle({
			width: '180px'
		});
	});

	it('reports keyboard resize previews and resize completion', () => {
		const onResize = vi.fn<(nextWidth: number) => void>();
		const onResizeEnd = vi.fn<(nextWidth: number) => void>();
		render(
			<table>
				<thead>
					<tr>
						<ResizableHeaderCell label="Name" width={160} resizeWidth={160} minWidth={80} onResize={onResize} onResizeEnd={onResizeEnd}>
							Name
						</ResizableHeaderCell>
					</tr>
				</thead>
			</table>
		);

		fireEvent.keyDown(screen.getByRole('slider', { name: 'Resize Name' }), { key: 'ArrowRight' });

		expect(onResize).toHaveBeenCalledWith(176);
		expect(onResizeEnd).toHaveBeenCalledWith(176);
	});
});
