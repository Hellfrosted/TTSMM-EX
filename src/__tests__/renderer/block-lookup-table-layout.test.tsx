import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Key } from 'react';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { BlockLookupColumnTitles } from '../../model';
import type { BlockLookupColumnConfig } from '../../renderer/block-lookup-column-definitions';
import {
	BlockLookupHeaderCell,
	getBlockLookupCellAlignment,
	getBlockLookupTableScrollWidth,
	getResponsiveBlockLookupColumns,
	resolveBlockLookupColumnWidth
} from '../../renderer/views/block-lookup-table-layout';

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

function createColumn(overrides: Partial<BlockLookupColumnConfig> = {}): BlockLookupColumnConfig {
	return {
		key: 'blockName',
		title: BlockLookupColumnTitles.BLOCK,
		visible: true,
		defaultWidth: 220,
		minWidth: 120,
		...overrides
	};
}

describe('block-lookup-table-layout', () => {
	it('adds table padding when calculating virtual table scroll width', () => {
		expect(
			getBlockLookupTableScrollWidth([
				createColumn({
					key: 'preview',
					title: BlockLookupColumnTitles.PREVIEW,
					width: 92,
					defaultWidth: 92,
					minWidth: 76
				}),
				createColumn({
					key: 'spawnCommand',
					title: BlockLookupColumnTitles.SPAWN_COMMAND,
					width: 360,
					defaultWidth: 360,
					minWidth: 180
				}),
				createColumn({
					key: 'blockName',
					title: BlockLookupColumnTitles.BLOCK,
					width: 220,
					defaultWidth: 220,
					minWidth: 120
				})
			])
		).toBe(704);
	});

	it('keeps responsive columns within constrained widths', () => {
		const responsiveColumns = getResponsiveBlockLookupColumns(
			[
				createColumn({
					key: 'blockName',
					title: BlockLookupColumnTitles.BLOCK,
					width: 220,
					defaultWidth: 220,
					minWidth: 120
				}),
				createColumn({
					key: 'spawnCommand',
					title: BlockLookupColumnTitles.SPAWN_COMMAND,
					width: 360,
					defaultWidth: 360,
					minWidth: 180
				}),
				createColumn({
					key: 'internalName',
					title: BlockLookupColumnTitles.INTERNAL_NAME,
					width: 220,
					defaultWidth: 220,
					minWidth: 136
				}),
				createColumn({
					key: 'modTitle',
					title: BlockLookupColumnTitles.MOD,
					width: 200,
					defaultWidth: 200,
					minWidth: 120
				}),
				createColumn({
					key: 'preview',
					title: BlockLookupColumnTitles.PREVIEW,
					width: 92,
					defaultWidth: 92,
					minWidth: 76
				})
			],
			560
		);

		expect(responsiveColumns.map((column) => column.key)).toEqual(['blockName', 'spawnCommand', 'internalName']);
		expect(responsiveColumns.reduce((totalWidth, column) => totalWidth + resolveBlockLookupColumnWidth(column), 32)).toBeLessThanOrEqual(
			560
		);
	});

	it('fills block lookup viewport width with flexible columns', () => {
		const responsiveColumns = getResponsiveBlockLookupColumns(
			[
				createColumn({
					key: 'preview',
					title: BlockLookupColumnTitles.PREVIEW,
					width: 92,
					defaultWidth: 92,
					minWidth: 76
				}),
				createColumn({
					key: 'blockName',
					title: BlockLookupColumnTitles.BLOCK,
					width: 220,
					defaultWidth: 220,
					minWidth: 120
				}),
				createColumn({
					key: 'spawnCommand',
					title: BlockLookupColumnTitles.SPAWN_COMMAND,
					width: 360,
					defaultWidth: 360,
					minWidth: 180
				}),
				createColumn({
					key: 'modTitle',
					title: BlockLookupColumnTitles.MOD,
					width: 200,
					defaultWidth: 200,
					minWidth: 120
				})
			],
			1000
		);

		expect(responsiveColumns.find((column) => column.key === 'preview')?.width).toBe(92);
		expect(responsiveColumns.find((column) => column.key === 'spawnCommand')?.width).toBeGreaterThan(360);
		expect(responsiveColumns.find((column) => column.key === 'blockName')?.width).toBeGreaterThan(220);
		expect(responsiveColumns.find((column) => column.key === 'modTitle')?.width).toBeGreaterThan(200);
		expect((responsiveColumns.find((column) => column.key === 'spawnCommand')?.width || 0) - 360).toBeGreaterThan(
			(responsiveColumns.find((column) => column.key === 'blockName')?.width || 0) - 220
		);
		expect(responsiveColumns.reduce((totalWidth, column) => totalWidth + resolveBlockLookupColumnWidth(column), 32)).toBe(1000);
	});

	it('centers block lookup cells except block names', () => {
		expect(getBlockLookupCellAlignment('preview')).toBe('center');
		expect(getBlockLookupCellAlignment('spawnCommand')).toBe('center');
		expect(getBlockLookupCellAlignment('blockName')).toBe('left');
		expect(getBlockLookupCellAlignment('internalName')).toBe('center');
		expect(getBlockLookupCellAlignment('modTitle')).toBe('center');
	});

	it('reports keyboard resize previews and completion', () => {
		const onResize = vi.fn<(nextWidth: number) => void>();
		const onResizeEnd = vi.fn<(nextWidth: number) => void>();
		render(
			<table>
				<thead>
					<tr>
						<BlockLookupHeaderCell label="Block" width={220} resizeWidth={220} minWidth={120} onResize={onResize} onResizeEnd={onResizeEnd}>
							Block
						</BlockLookupHeaderCell>
					</tr>
				</thead>
			</table>
		);

		fireEvent.keyDown(screen.getByRole('slider', { name: 'Resize Block' }), { key: 'ArrowRight' });

		expect(screen.getByRole('columnheader', { name: /Block/ })).toHaveStyle({
			width: '220px'
		});
		expect(onResize).toHaveBeenCalledWith(236);
		expect(onResizeEnd).toHaveBeenCalledWith(236);
	});

	it('keeps the header menu in the viewport and returns focus after selecting an item', () => {
		vi.stubGlobal('innerWidth', 160);
		vi.stubGlobal('innerHeight', 120);
		const onClick = vi.fn<(info: { key: Key }) => void>();

		render(
			<table>
				<thead>
					<tr>
						<BlockLookupHeaderCell
							label="Block"
							width={220}
							resizeWidth={220}
							minWidth={120}
							headerMenu={{
								items: [
									{ key: 'hide:blockName', label: 'Hide Block' },
									{ type: 'divider' },
									{ key: 'view-options', label: 'View Options' }
								],
								onClick
							}}
						>
							<button type="button">Block</button>
						</BlockLookupHeaderCell>
					</tr>
				</thead>
			</table>
		);

		const opener = screen.getByRole('button', { name: 'Block' });
		opener.focus();
		fireEvent.keyDown(opener, { key: 'ContextMenu' });

		const menu = screen.getByRole('menu', { name: 'Block column options' });
		expect(menu).toHaveStyle({ left: '8px', top: '8px' });
		expect(screen.getByRole('separator')).toBeInTheDocument();

		fireEvent.click(screen.getByRole('menuitem', { name: 'Hide Block' }));

		expect(onClick).toHaveBeenCalledWith({ key: 'hide:blockName' });
		expect(opener).toHaveFocus();
		expect(screen.queryByRole('menu', { name: 'Block column options' })).not.toBeInTheDocument();
	});
});
