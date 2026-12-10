import { type BlockLookupColumnConfig, DEFAULT_BLOCK_LOOKUP_COLUMNS } from 'renderer/block-lookup-column-definitions';
import type { BlockLookupColumnKey } from 'renderer/block-lookup-table-workspace';
import { VirtualTableHeaderCell, type VirtualTableHeaderCellProps } from 'renderer/components/virtual-table-primitives';
import {
	getVirtualTableColumnWidthStyle,
	getVirtualTableFixedColumnStyle,
	getVirtualTableScrollWidth,
	setVirtualTableColumnWidthVariable
} from 'renderer/virtual-table-geometry';

const BLOCK_LOOKUP_HEADER_MENU_OPEN_EVENT = 'block-lookup-header-menu-open';
const BLOCK_LOOKUP_TABLE_PADDING_WIDTH = 32;

const BLOCK_LOOKUP_RESPONSIVE_COLUMN_PRIORITY: BlockLookupColumnKey[] = [
	'blockName',
	'spawnCommand',
	'internalName',
	'modTitle',
	'preview'
];
const BLOCK_LOOKUP_CORE_COLUMN_KEYS = new Set<BlockLookupColumnKey>(['blockName', 'spawnCommand']);
const BLOCK_LOOKUP_FILL_WEIGHTS: Partial<Record<BlockLookupColumnKey, number>> = {
	spawnCommand: 1.5,
	blockName: 1,
	internalName: 1,
	modTitle: 1
};

export function isBlockLookupColumnKey(value: string): value is BlockLookupColumnKey {
	return DEFAULT_BLOCK_LOOKUP_COLUMNS.some((column) => column.key === value);
}

export function resolveBlockLookupColumnWidth(column: BlockLookupColumnConfig) {
	return column.width ?? column.defaultWidth;
}

export function getBlockLookupColumnMinWidth(column: BlockLookupColumnConfig) {
	return Math.max(column.minWidth, Math.ceil(column.title.length * 8 + 34));
}

export function getBlockLookupColumnWidthStyle(columnKey: string, width: number) {
	return getVirtualTableColumnWidthStyle('block-lookup', columnKey, width);
}

export function getBlockLookupVirtualColumnStyle(width: number | string) {
	return getVirtualTableFixedColumnStyle(width);
}

export function getBlockLookupCellAlignment(columnKey: string) {
	return columnKey === 'blockName' ? 'left' : 'center';
}

export function setBlockLookupColumnWidthVariable(container: HTMLElement | null, columnKey: string, width: number) {
	setVirtualTableColumnWidthVariable(container, 'block-lookup', columnKey, width);
}

export function getBlockLookupTableScrollWidth(columns: BlockLookupColumnConfig[]) {
	return getVirtualTableScrollWidth(columns.map(resolveBlockLookupColumnWidth), BLOCK_LOOKUP_TABLE_PADDING_WIDTH);
}

type BlockLookupHeaderCellProps = Omit<VirtualTableHeaderCellProps, 'resizePerfPrefix' | 'menuOpenEvent' | 'menuEstimatedHeight'>;

export function BlockLookupHeaderCell(props: BlockLookupHeaderCellProps) {
	return (
		<VirtualTableHeaderCell
			{...props}
			resizePerfPrefix="blockLookup.columnResize"
			menuOpenEvent={BLOCK_LOOKUP_HEADER_MENU_OPEN_EVENT}
			menuEstimatedHeight={180}
		/>
	);
}

export function getResponsiveBlockLookupColumns(columns: BlockLookupColumnConfig[], availableTableWidth = 0): BlockLookupColumnConfig[] {
	const visibleColumns = columns.filter((column) => column.visible);
	if (availableTableWidth <= 0 || visibleColumns.length <= 1) {
		return visibleColumns;
	}

	const availableColumnWidth = Math.max(0, availableTableWidth - 32);
	const visibleMinWidth = visibleColumns.reduce((totalWidth, column) => totalWidth + getBlockLookupColumnMinWidth(column), 0);
	if (visibleMinWidth <= availableColumnWidth) {
		const columnsWithMinimums = visibleColumns.map((column) => ({
			...column,
			width: Math.max(getBlockLookupColumnMinWidth(column), resolveBlockLookupColumnWidth(column))
		}));
		const visibleConfiguredWidth = columnsWithMinimums.reduce(
			(totalWidth, column) => totalWidth + resolveBlockLookupColumnWidth(column),
			0
		);
		if (visibleConfiguredWidth <= availableColumnWidth) {
			const extraWidth = availableColumnWidth - visibleConfiguredWidth;
			const fillColumns = columnsWithMinimums.filter((column) => BLOCK_LOOKUP_FILL_WEIGHTS[column.key]);
			const totalWeight = fillColumns.reduce((weightSum, column) => weightSum + (BLOCK_LOOKUP_FILL_WEIGHTS[column.key] || 0), 0);
			let remainingWidth = extraWidth;
			return columnsWithMinimums.map((column) => {
				const fillIndex = fillColumns.findIndex((fillColumn) => fillColumn.key === column.key);
				if (fillIndex === -1 || totalWeight <= 0) {
					return column;
				}
				const widthShare =
					fillIndex === fillColumns.length - 1
						? remainingWidth
						: Math.floor((extraWidth * (BLOCK_LOOKUP_FILL_WEIGHTS[column.key] || 0)) / totalWeight);
				remainingWidth -= widthShare;
				return {
					...column,
					width: resolveBlockLookupColumnWidth(column) + widthShare
				};
			});
		}

		let remainingWidth = availableColumnWidth - visibleMinWidth;
		return columnsWithMinimums.map((column) => {
			const minWidth = getBlockLookupColumnMinWidth(column);
			const extraWidth = Math.min(Math.max(0, resolveBlockLookupColumnWidth(column) - minWidth), remainingWidth);
			remainingWidth -= extraWidth;
			return Object.assign(column, { width: minWidth + extraWidth });
		});
	}

	const visibleByKey = new Map(visibleColumns.map((column) => [column.key, column]));
	const selectedKeys = new Set<BlockLookupColumnKey>();
	let selectedMinWidth = 0;

	BLOCK_LOOKUP_RESPONSIVE_COLUMN_PRIORITY.forEach((key) => {
		const column = visibleByKey.get(key);
		if (!column || !BLOCK_LOOKUP_CORE_COLUMN_KEYS.has(key)) {
			return;
		}

		selectedKeys.add(key);
		selectedMinWidth += getBlockLookupColumnMinWidth(column);
	});

	if (selectedKeys.size === 0 && visibleColumns[0]) {
		selectedKeys.add(visibleColumns[0].key);
		selectedMinWidth += getBlockLookupColumnMinWidth(visibleColumns[0]);
	}

	BLOCK_LOOKUP_RESPONSIVE_COLUMN_PRIORITY.forEach((key) => {
		const column = visibleByKey.get(key);
		const minWidth = column ? getBlockLookupColumnMinWidth(column) : 0;
		if (!column || selectedKeys.has(key) || selectedMinWidth + minWidth > availableColumnWidth) {
			return;
		}

		selectedKeys.add(key);
		selectedMinWidth += minWidth;
	});

	return visibleColumns.reduce<BlockLookupColumnConfig[]>((selectedColumns, column) => {
		if (selectedKeys.has(column.key)) {
			selectedColumns.push({
				...column,
				width: getBlockLookupColumnMinWidth(column)
			});
		}
		return selectedColumns;
	}, []);
}
