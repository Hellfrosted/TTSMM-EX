import { MainColumnTitles } from 'model';
import type { Dispatch, Key, DragEvent as ReactDragEvent, ReactNode, RefObject, SetStateAction } from 'react';
import {
	VirtualTableHeaderCell,
	type VirtualTableHeaderCellProps,
	type VirtualTableHeaderMenuItem
} from 'renderer/components/virtual-table-primitives';
import { canSetMainColumnVisibility } from 'renderer/main-column-visibility';
import { markPerfInteraction } from 'renderer/perf';
import type { MainSortState } from 'renderer/state/main-collection-table-store';
import { getResolvedMainColumnMinWidth } from 'shared/main-collection-view-config';
import {
	DEFAULT_SELECTION_COLUMN_WIDTH,
	getColumnWidthStyle,
	getColumnWidthVariableName,
	isMainColumnTitle,
	setColumnWidthVariable
} from './main-collection-table-layout';

const HEADER_MENU_OPEN_EVENT = 'main-collection-header-menu-open';

export interface MainCollectionHeaderColumn {
	title: string;
	width?: number | string;
	sorter?: unknown;
	headerAccessory?: ReactNode;
}

type HeaderMenuItem = VirtualTableHeaderMenuItem;

export type ResizableHeaderCellProps = Omit<VirtualTableHeaderCellProps, 'resizePerfPrefix' | 'menuOpenEvent' | 'menuEstimatedHeight'>;

export function ResizableHeaderCell(props: ResizableHeaderCellProps) {
	return (
		<VirtualTableHeaderCell
			{...props}
			resizePerfPrefix="collection.columnResize"
			menuOpenEvent={HEADER_MENU_OPEN_EVENT}
			menuEstimatedHeight={48}
		/>
	);
}

export { canSetMainColumnVisibility };

export function getNextMainCollectionSortState(currentSort: MainSortState, columnTitle: string): MainSortState {
	if (currentSort.columnTitle !== columnTitle) {
		return { columnTitle, order: 'ascend' };
	}

	return {
		columnTitle,
		order: currentSort.order === 'ascend' ? 'descend' : 'ascend'
	};
}

interface MainCollectionHeaderColumnBehaviorOptions {
	columnActiveConfig?: Record<string, boolean>;
	currentWidth: number;
	draggingColumnTitle?: MainColumnTitles;
	hiddenColumnTitles: MainColumnTitles[];
	openMainViewSettingsCallback?: () => void;
	resolvedColumnWidths: Record<string, number>;
	setDraggingColumnTitle: Dispatch<SetStateAction<MainColumnTitles | undefined>>;
	setMainColumnOrderCallback?: (sourceTitle: MainColumnTitles, targetTitle: MainColumnTitles) => unknown;
	setMainColumnVisibilityCallback?: (columnTitle: MainColumnTitles, visible: boolean) => unknown;
	setMainColumnWidthCallback?: (columnTitle: MainColumnTitles, width: number) => unknown;
	tableRootRef: RefObject<HTMLDivElement | null>;
}

export function getMainCollectionHeaderColumnBehavior(columnTitle: MainColumnTitles, options: MainCollectionHeaderColumnBehaviorOptions) {
	const {
		columnActiveConfig,
		currentWidth,
		draggingColumnTitle,
		hiddenColumnTitles,
		openMainViewSettingsCallback,
		resolvedColumnWidths,
		setDraggingColumnTitle,
		setMainColumnOrderCallback,
		setMainColumnVisibilityCallback,
		setMainColumnWidthCallback,
		tableRootRef
	} = options;
	const canHideColumn = canSetMainColumnVisibility(columnTitle, false, columnActiveConfig);
	const contextMenuItems: HeaderMenuItem[] = [
		{
			key: `hide:${columnTitle}`,
			label: `Hide ${columnTitle}`,
			disabled: !canHideColumn
		}
	];

	if (hiddenColumnTitles.length > 0) {
		contextMenuItems.push({
			type: 'divider'
		});
		hiddenColumnTitles.forEach((hiddenColumnTitle) => {
			contextMenuItems.push({
				key: `show:${hiddenColumnTitle}`,
				label: `Show ${hiddenColumnTitle}`
			});
		});
	}

	if (openMainViewSettingsCallback) {
		contextMenuItems.push({
			type: 'divider'
		});
		contextMenuItems.push({
			key: 'view-options',
			label: 'View Options'
		});
	}

	const restorePersistedColumnWidth = () => {
		const persistedWidth = resolvedColumnWidths[columnTitle];
		if (persistedWidth === undefined) {
			tableRootRef.current?.style.removeProperty(getColumnWidthVariableName(columnTitle));
			return;
		}
		setColumnWidthVariable(tableRootRef.current, columnTitle, persistedWidth);
	};

	return {
		width: getColumnWidthStyle(columnTitle, currentWidth),
		onHeaderCell: () => ({
			label: columnTitle,
			'data-column-title': columnTitle,
			width: getColumnWidthStyle(columnTitle, currentWidth),
			resizeWidth: currentWidth,
			minWidth: getResolvedMainColumnMinWidth(columnTitle),
			draggable: true,
			className: draggingColumnTitle === columnTitle ? 'is-dragging' : undefined,
			onDragStart: (event: ReactDragEvent<HTMLTableCellElement>) => {
				event.dataTransfer.effectAllowed = 'move';
				event.dataTransfer.setData('text/plain', columnTitle);
				setDraggingColumnTitle(columnTitle);
			},
			onDragOver: (event: ReactDragEvent<HTMLTableCellElement>) => {
				if (draggingColumnTitle && draggingColumnTitle !== columnTitle) {
					event.preventDefault();
					event.dataTransfer.dropEffect = 'move';
				}
			},
			onDrop: (event: ReactDragEvent<HTMLTableCellElement>) => {
				event.preventDefault();
				const sourceTitle = event.dataTransfer.getData('text/plain');
				setDraggingColumnTitle(undefined);
				if (isMainColumnTitle(sourceTitle)) {
					void Promise.resolve(setMainColumnOrderCallback?.(sourceTitle, columnTitle));
				}
			},
			onDragEnd: () => {
				setDraggingColumnTitle(undefined);
			},
			headerMenu: {
				items: contextMenuItems,
				onClick: (info: { key: Key }) => {
					const key = info.key.toString();
					if (key === 'view-options') {
						openMainViewSettingsCallback?.();
						return;
					}

					if (key.startsWith('hide:')) {
						applyMainColumnVisibilityMenuAction(key, false, columnActiveConfig, setMainColumnVisibilityCallback);
					}

					if (key.startsWith('show:')) {
						applyMainColumnVisibilityMenuAction(key, true, columnActiveConfig, setMainColumnVisibilityCallback);
					}
				}
			},
			onResize: (nextWidth: number) => {
				setColumnWidthVariable(tableRootRef.current, columnTitle, nextWidth);
			},
			onResizeEnd: (nextWidth: number) => {
				setColumnWidthVariable(tableRootRef.current, columnTitle, nextWidth);
				void (async () => {
					try {
						const persisted = await Promise.resolve(setMainColumnWidthCallback?.(columnTitle, nextWidth));
						if (persisted !== false) {
							return;
						}
					} catch {
						// The caller reports write failures separately; this only restores the local preview width.
					}

					restorePersistedColumnWidth();
				})();
			}
		}),
		onCell: () => ({
			'data-column-title': columnTitle,
			style: {
				width: getColumnWidthStyle(columnTitle, currentWidth)
			}
		})
	};
}

interface MainCollectionVirtualHeaderRowProps<TColumn extends MainCollectionHeaderColumn> {
	columns: TColumn[];
	selectionControl: ReactNode;
	sortState: MainSortState;
	sortedRowsCount: number;
	getHeaderCellProps: (column: TColumn) => ResizableHeaderCellProps | undefined;
	isColumnSortable: (column: TColumn) => boolean;
	onSortStateChange: (nextSortState: MainSortState | ((currentSortState: MainSortState) => MainSortState)) => void;
}

function applyMainColumnVisibilityMenuAction(
	key: string,
	visible: boolean,
	columnActiveConfig: Parameters<typeof canSetMainColumnVisibility>[2],
	setMainColumnVisibilityCallback: ((columnTitle: MainColumnTitles, visible: boolean) => unknown) | undefined
) {
	const title = key.slice(visible ? 'show:'.length : 'hide:'.length);
	if (!isMainColumnTitle(title)) {
		return;
	}
	if (!visible && !canSetMainColumnVisibility(title, false, columnActiveConfig)) {
		return;
	}
	void Promise.resolve(setMainColumnVisibilityCallback?.(title, visible));
}

export function MainCollectionVirtualHeaderRow<TColumn extends MainCollectionHeaderColumn>({
	columns,
	selectionControl,
	sortState,
	sortedRowsCount,
	getHeaderCellProps,
	isColumnSortable,
	onSortStateChange
}: MainCollectionVirtualHeaderRowProps<TColumn>) {
	return (
		<tr>
			<th className="MainCollectionVirtualSelectionCell" style={{ width: DEFAULT_SELECTION_COLUMN_WIDTH }}>
				{selectionControl}
			</th>
			{columns.map((column) => {
				const headerProps = getHeaderCellProps(column);
				const sortable = isColumnSortable(column);
				const sorted = sortState.columnTitle === column.title;
				const widthStyle = headerProps?.width ?? column.width;
				return (
					<ResizableHeaderCell
						key={column.title}
						{...(headerProps || {})}
						aria-sort={sorted ? (sortState.order === 'ascend' ? 'ascending' : 'descending') : 'none'}
						className={`MainCollectionVirtualHeaderCell ${sortable ? 'is-sortable' : ''} ${sorted ? 'is-sorted' : ''}`}
						style={{ ...headerProps?.style, width: widthStyle }}
					>
						<button
							type="button"
							className="MainCollectionVirtualHeaderButton"
							draggable={false}
							disabled={!sortable}
							onClick={() => {
								if (!sortable) {
									return;
								}
								markPerfInteraction('collection.sort', {
									column: column.title,
									rows: sortedRowsCount
								});
								onSortStateChange((currentSort) => getNextMainCollectionSortState(currentSort, column.title));
							}}
						>
							<span>{column.title}</span>
							{sortable ? (
								<span className="MainCollectionVirtualSortIndicator" aria-hidden="true">
									{sorted ? (sortState.order === 'ascend' ? '▲' : '▼') : null}
								</span>
							) : null}
						</button>
						{column.headerAccessory}
					</ResizableHeaderCell>
				);
			})}
			<th className="MainCollectionVirtualFillerCell" aria-hidden="true" />
		</tr>
	);
}
