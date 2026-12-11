import { useVirtualizer } from '@tanstack/react-virtual';
import { ExternalLink, RefreshCw, Search } from 'lucide-react';
import type { AppConfig, AppState, ModCollection, ModsBrowserColumnKey } from 'model';
import { MODS_BROWSER_COLUMN_KEYS } from 'model';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
	countModsBrowserItemsByState,
	filterModsBrowserItems,
	getModsBrowserItemState,
	getModsBrowserItemStateLabel,
	type ModsBrowserCatalogue,
	type ModsBrowserItem,
	type ModsBrowserRefreshMode,
	type ModsBrowserSortDirection,
	type ModsBrowserSortKey,
	type ModsBrowserStateFilter,
	sortModsBrowserItems
} from 'shared/mods-browser';
import { normalizedOrder } from 'shared/view-config';
import api from '../Api';
import { DesktopButton, DesktopIconButton, DesktopInput, DesktopSelect } from '../components/DesktopControls';
import { TableColumnControls } from '../components/table-column-controls';
import { VirtualTableBody, VirtualTableRow, getRenderedVirtualRows } from '../components/virtual-table-primitives';
import { useTableViewConfigSettings } from '../hooks/use-table-view-config-settings';
import { VIRTUAL_TABLE_OVERSCAN } from '../virtual-table-geometry';
import { type ModsBrowserOperation, useModsBrowserWorkflow } from './use-mods-browser-workflow';

const MODS_BROWSER_COLUMN_TITLES: Record<ModsBrowserColumnKey, string> = {
	author: 'Author',
	dependencies: 'Dependencies',
	preview: 'Preview',
	size: 'Size',
	status: 'Status',
	tags: 'Tags',
	title: 'Title',
	updated: 'Updated'
};

const DEFAULT_COLUMN_WIDTHS: Record<ModsBrowserColumnKey, number> = {
	author: 150,
	dependencies: 200,
	preview: 96,
	size: 110,
	status: 180,
	tags: 190,
	title: 300,
	updated: 130
};

const STATE_FILTERS: Array<{ state: ModsBrowserStateFilter; label: string }> = [
	{ label: 'All', state: 'all' },
	{ label: 'Not subscribed', state: 'not-subscribed' },
	{ label: 'Subscribed', state: 'subscribed' },
	{ label: 'Installed', state: 'installed' },
	{ label: 'Unknown state', state: 'unknown' }
];

const SORTABLE_COLUMNS: readonly ModsBrowserSortKey[] = ['title', 'author', 'status', 'tags', 'updated', 'size', 'dependencies'];

function isSortableColumn(column: ModsBrowserColumnKey): column is ModsBrowserSortKey {
	return SORTABLE_COLUMNS.some((sortableColumn) => sortableColumn === column);
}

const REGULAR_ROW_HEIGHT = 56;
const COMPACT_ROW_HEIGHT = 40;
const VIRTUAL_SCROLLING_RESET_DELAY_MS = 120;

interface ModsBrowserViewProps {
	appState: {
		config: AppConfig;
		activeCollection?: ModCollection;
		updateState: AppState['updateState'];
	};
}

function getVisibleColumns(config: AppConfig): ModsBrowserColumnKey[] {
	const browserConfig = config.viewConfigs.modsBrowser;
	return normalizedOrder(browserConfig?.columnOrder, MODS_BROWSER_COLUMN_KEYS).filter(
		(column) => browserConfig?.columnActiveConfig?.[column] !== false
	);
}

function getColumnWidth(config: AppConfig, column: ModsBrowserColumnKey): number {
	return config.viewConfigs.modsBrowser?.columnWidthConfig?.[column] ?? DEFAULT_COLUMN_WIDTHS[column];
}

function cloneConfigWithModsBrowser(config: AppConfig, update: NonNullable<AppConfig['viewConfigs']['modsBrowser']>): AppConfig {
	return {
		...config,
		viewConfigs: {
			...config.viewConfigs,
			modsBrowser: {
				...config.viewConfigs.modsBrowser,
				...update
			}
		}
	};
}

function formatFileSize(fileSize: number): string {
	if (!Number.isFinite(fileSize) || fileSize <= 0) {
		return 'Unknown size';
	}
	if (fileSize < 1024) {
		return `${fileSize} B`;
	}
	if (fileSize < 1024 * 1024) {
		return `${(fileSize / 1024).toFixed(1)} KB`;
	}
	return `${(fileSize / (1024 * 1024)).toFixed(1)} MB`;
}

function formatWorkshopDate(epochSeconds: number): string {
	if (!epochSeconds) {
		return 'Unknown';
	}
	return new Date(epochSeconds * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function getStatusText(item: ModsBrowserItem): string {
	const label = getModsBrowserItemStateLabel(getModsBrowserItemState(item));
	const suffixes: string[] = [];
	if (item.downloading) {
		suffixes.push('Downloading');
	} else if (item.downloadPending) {
		suffixes.push('Download pending');
	}
	if (item.needsUpdate) {
		suffixes.push('Update available');
	}
	return suffixes.length > 0 ? `${label} · ${suffixes.join(' · ')}` : label;
}

function getDependencyLabel(item: ModsBrowserItem, dependencyId: string): string {
	return item.dependencyNames[dependencyId] ?? dependencyId;
}

function getDependencyNamesText(item: ModsBrowserItem): string {
	return item.dependencyIds.map((id) => getDependencyLabel(item, id)).join(', ');
}

const CELL_RENDERERS: Record<ModsBrowserColumnKey, (item: ModsBrowserItem) => ReactNode> = {
	author: (item) => <span className="ModsBrowserCellText">{item.authorName ?? 'Unknown author'}</span>,
	dependencies: (item) => (
		<span className="ModsBrowserCellText" title={getDependencyNamesText(item)}>
			{item.dependencyIds.length === 0 ? 'None known' : getDependencyNamesText(item)}
		</span>
	),
	preview: (item) =>
		item.previewUrl ? (
			<img src={item.previewUrl} alt="" loading="lazy" className="ModsBrowserPreviewImage" />
		) : (
			<span className="ModsBrowserMutedText">No preview</span>
		),
	size: (item) => formatFileSize(item.fileSize),
	status: (item) => <span className="ModsBrowserCellText">{getStatusText(item)}</span>,
	tags: (item) => (
		<span className="ModsBrowserCellText" title={item.tags.join(', ')}>
			{item.tags.length > 0 ? item.tags.join(', ') : 'No tags'}
		</span>
	),
	title: (item) => (
		<span className="ModsBrowserCellText" title={item.title}>
			{item.title}
		</span>
	),
	updated: (item) => formatWorkshopDate(item.timeUpdated)
};

function ModsBrowserInspectorActions({
	item,
	operationBusy,
	onOperation
}: {
	item: ModsBrowserItem;
	operationBusy: boolean;
	onOperation: (operation: ModsBrowserOperation, item: ModsBrowserItem) => void;
}) {
	const showDownload =
		item.subscribed === true && !item.downloading && !item.downloadPending && (item.needsUpdate === true || item.installed === false);
	return (
		<div className="ModsBrowserInspectorActions">
			{/* Gate on the subscription flag, not the derived label: Steam can
			    still report Installed after unsubscribe until restart. */}
			{item.subscribed === false ? (
				<DesktopButton disabled={operationBusy} onClick={() => onOperation('subscribe', item)}>
					Subscribe
				</DesktopButton>
			) : null}
			{item.subscribed === true ? (
				<DesktopButton disabled={operationBusy} onClick={() => onOperation('unsubscribe', item)}>
					Unsubscribe
				</DesktopButton>
			) : null}
			{showDownload ? (
				<DesktopButton disabled={operationBusy} onClick={() => onOperation('download', item)}>
					{item.needsUpdate ? 'Download update' : 'Download'}
				</DesktopButton>
			) : null}
			<DesktopButton
				icon={<ExternalLink size={14} aria-hidden="true" />}
				onClick={() => {
					api.openModBrowser(BigInt(item.workshopId));
				}}
			>
				Show in Browser
			</DesktopButton>
			<DesktopButton
				icon={<ExternalLink size={14} aria-hidden="true" />}
				onClick={() => {
					api.openModSteam(BigInt(item.workshopId));
				}}
			>
				Show in Steam
			</DesktopButton>
		</div>
	);
}

function ModsBrowserDependencyList({
	item,
	catalogueItemsById,
	onSelectDependency
}: {
	item: ModsBrowserItem;
	catalogueItemsById: ReadonlyMap<string, ModsBrowserItem>;
	onSelectDependency: (workshopId: string) => void;
}) {
	if (item.dependencyIds.length === 0) {
		return <p>No Workshop dependencies are known for this item.</p>;
	}
	return (
		<section aria-label="Workshop dependencies">
			<h3>Dependencies</h3>
			<ul className="ModsBrowserDependencyList">
				{item.dependencyIds.map((dependencyId) => {
					const label = getDependencyLabel(item, dependencyId);
					return catalogueItemsById.has(dependencyId) ? (
						<li key={dependencyId}>
							<button type="button" onClick={() => onSelectDependency(dependencyId)}>
								{label}
							</button>
						</li>
					) : (
						<li key={dependencyId}>{label}</li>
					);
				})}
			</ul>
		</section>
	);
}

function ModsBrowserInspectorSummary({ item, activeCollection }: { item: ModsBrowserItem; activeCollection: ModCollection | undefined }) {
	const inActiveCollection = activeCollection?.mods.includes(`workshop:${item.workshopId}`) ?? false;
	return (
		<>
			<h2>{item.title}</h2>
			{item.previewUrl ? <img src={item.previewUrl} alt="" /> : null}
			<p>{getStatusText(item)}</p>
			<p>By {item.authorName ?? 'unknown author'}</p>
			<p>
				Workshop ID <code>{item.workshopId}</code>
			</p>
			<p>
				{formatFileSize(item.fileSize)} · Updated {formatWorkshopDate(item.timeUpdated)} · Created {formatWorkshopDate(item.timeCreated)}
			</p>
			{item.tags.length > 0 ? <p>Tags: {item.tags.join(', ')}</p> : null}
			{activeCollection ? (
				<p>
					{inActiveCollection
						? `In the saved active collection “${activeCollection.name}”.`
						: `Not in the saved active collection “${activeCollection.name}”.`}
				</p>
			) : (
				<p>No active collection is loaded.</p>
			)}
		</>
	);
}

function ModsBrowserInspector({
	item,
	catalogueItemsById,
	activeCollection,
	operationBusy,
	operationMessage,
	onOperation,
	onSelectDependency
}: {
	item: ModsBrowserItem | undefined;
	catalogueItemsById: ReadonlyMap<string, ModsBrowserItem>;
	activeCollection: ModCollection | undefined;
	operationBusy: boolean;
	operationMessage: string | undefined;
	onOperation: (operation: ModsBrowserOperation, item: ModsBrowserItem) => void;
	onSelectDependency: (workshopId: string) => void;
}) {
	if (!item) {
		return (
			<aside className="ModsBrowserInspector" aria-label="Mods Browser inspector">
				<p>Select a Workshop item to inspect it.</p>
			</aside>
		);
	}

	const state = getModsBrowserItemState(item);

	return (
		<aside className="ModsBrowserInspector" aria-label="Mods Browser inspector">
			<ModsBrowserInspectorSummary item={item} activeCollection={activeCollection} />
			<ModsBrowserInspectorActions item={item} operationBusy={operationBusy} onOperation={onOperation} />
			{state === 'unknown' ? (
				<p>Subscription state is unknown because Steamworks is not ready. Subscribe from the Workshop page if needed.</p>
			) : null}
			<p>After subscribing, this mod appears in Mod Collections once Steam has downloaded it; enable it there.</p>
			{operationMessage ? <p role="status">{operationMessage}</p> : null}
			<ModsBrowserDependencyList item={item} catalogueItemsById={catalogueItemsById} onSelectDependency={onSelectDependency} />
			{item.description ? (
				<section aria-label="Workshop description">
					<h3>Description</h3>
					<p className="ModsBrowserDescription">{item.description}</p>
				</section>
			) : null}
		</aside>
	);
}

interface ModsBrowserHeaderProps {
	snapshotLabel: string;
	warnings: string[];
	query: string;
	onQueryChange: (query: string) => void;
	tagFilter: string;
	onTagFilterChange: (tag: string) => void;
	availableTags: string[];
	smallRows: boolean;
	onCompactRowsChange: (smallRows: boolean) => void;
	loading: boolean;
	onReload: () => void;
	counts: ReturnType<typeof countModsBrowserItemsByState>;
	stateFilter: ModsBrowserStateFilter;
	onStateFilterChange: (state: ModsBrowserStateFilter) => void;
	refreshingMode: ModsBrowserRefreshMode | undefined;
	refreshMessage: string | undefined;
	error: string | undefined;
	onRefresh: (mode: ModsBrowserRefreshMode) => void;
	config: AppConfig;
	onColumnVisibilityChange: (column: ModsBrowserColumnKey, visible: boolean) => void;
	onColumnWidthChange: (column: ModsBrowserColumnKey, width: number | undefined) => void;
	onColumnMove: (column: ModsBrowserColumnKey, direction: -1 | 1) => void;
}

function ModsBrowserHeader(props: ModsBrowserHeaderProps) {
	const {
		availableTags,
		config,
		counts,
		error,
		loading,
		onColumnMove,
		onColumnVisibilityChange,
		onColumnWidthChange,
		onCompactRowsChange,
		onQueryChange,
		onRefresh,
		onReload,
		onStateFilterChange,
		onTagFilterChange,
		query,
		refreshMessage,
		refreshingMode,
		smallRows,
		snapshotLabel,
		stateFilter,
		tagFilter,
		warnings
	} = props;
	return (
		<header className="WorkspaceHeader ModsBrowserHeader">
			<div className="ModsBrowserTitle">
				<h1>Mods Browser</h1>
				<p>{snapshotLabel}</p>
				{warnings.map((warning) => (
					<p key={warning} className="ModsBrowserWarning">
						{warning}
					</p>
				))}
			</div>

			<div className="ModsBrowserToolbar">
				<div className="ModsBrowserSearchControl">
					<Search className="ModsBrowserSearchIcon" size={16} aria-hidden="true" />
					<DesktopInput
						aria-label="Search Mods Browser"
						placeholder="Search title, author, tag, Workshop ID"
						type="search"
						value={query}
						onChange={(event) => onQueryChange(event.target.value)}
					/>
				</div>
				<DesktopSelect aria-label="Filter by tag" value={tagFilter} onChange={(event) => onTagFilterChange(event.target.value)}>
					<option value="">All tags</option>
					{availableTags.map((tag) => (
						<option key={tag} value={tag}>
							{tag}
						</option>
					))}
				</DesktopSelect>
				<label className="ModsBrowserCompactToggle">
					<input type="checkbox" checked={smallRows} onChange={(event) => onCompactRowsChange(event.target.checked)} />
					<span>Compact rows</span>
				</label>
				<DesktopIconButton aria-label="Reload Mods Browser catalogue" disabled={loading} onClick={onReload}>
					<RefreshCw size={16} aria-hidden="true" />
				</DesktopIconButton>
			</div>

			<div className="ModsBrowserFilters" role="group" aria-label="Mods Browser subscription state filters">
				{STATE_FILTERS.map((filter) => {
					const count = filter.state === 'all' ? counts.total : counts[filter.state];
					return (
						<button
							key={filter.state}
							type="button"
							aria-pressed={stateFilter === filter.state}
							onClick={() => onStateFilterChange(filter.state)}
						>
							{filter.label} ({count})
						</button>
					);
				})}
			</div>

			<div className="ModsBrowserRefreshActions">
				<DesktopButton
					disabled={refreshingMode !== undefined}
					loading={refreshingMode === 'steamworks'}
					onClick={() => onRefresh('steamworks')}
				>
					Discover via Steamworks
				</DesktopButton>
				<DesktopButton disabled={refreshingMode !== undefined} loading={refreshingMode === 'web-api'} onClick={() => onRefresh('web-api')}>
					Re-check via Web API
				</DesktopButton>
				{refreshMessage ? (
					<span role="status" className="ModsBrowserRefreshMessage">
						{refreshMessage}
					</span>
				) : null}
				{error ? (
					<span role="alert" className="ModsBrowserError">
						{error}
					</span>
				) : null}
			</div>

			<TableColumnControls
				columns={MODS_BROWSER_COLUMN_KEYS}
				config={config.viewConfigs.modsBrowser}
				groupLabel="Mods Browser table settings"
				titles={MODS_BROWSER_COLUMN_TITLES}
				onVisibilityChange={onColumnVisibilityChange}
				onWidthChange={onColumnWidthChange}
				onMove={onColumnMove}
			/>
		</header>
	);
}

interface ModsBrowserCatalogueTableProps {
	sortedItems: ModsBrowserItem[];
	visibleColumns: ModsBrowserColumnKey[];
	config: AppConfig;
	sortKey: ModsBrowserSortKey;
	sortDirection: ModsBrowserSortDirection;
	onSort: (column: ModsBrowserColumnKey) => void;
	selectedItemId: string | undefined;
	onSelect: (workshopId: string) => void;
	loading: boolean;
	busy: boolean;
	smallRows: boolean;
}

function ModsBrowserCatalogueTable({
	busy,
	config,
	loading,
	onSelect,
	onSort,
	selectedItemId,
	smallRows,
	sortDirection,
	sortKey,
	sortedItems,
	visibleColumns
}: ModsBrowserCatalogueTableProps) {
	const tableScrollRef = useRef<HTMLDivElement | null>(null);
	const tableScrollWidth = useMemo(
		() => visibleColumns.reduce((total, column) => total + getColumnWidth(config, column), 0),
		[config, visibleColumns]
	);
	const rowHeight = smallRows ? COMPACT_ROW_HEIGHT : REGULAR_ROW_HEIGHT;

	// fallow-ignore-next-line added-suppression
	// oxlint-disable-next-line react/incompatible-library -- TanStack Virtualizer returns unmemoizable controller functions by design; React Compiler skips memoizing this hook.
	const rowVirtualizer = useVirtualizer({
		count: sortedItems.length,
		estimateSize: () => rowHeight,
		getScrollElement: () => tableScrollRef.current,
		initialRect: { height: 640, width: 1024 },
		isScrollingResetDelay: VIRTUAL_SCROLLING_RESET_DELAY_MS,
		overscan: VIRTUAL_TABLE_OVERSCAN,
		useFlushSync: false
	});
	const { renderedVirtualRows, virtualBodyHeight } = getRenderedVirtualRows(rowVirtualizer, sortedItems.length, rowHeight);

	// estimateSize changes do not invalidate cached measurements by
	// themselves; without this, compact/regular toggles keep stale offsets.
	useEffect(() => {
		rowVirtualizer.measure();
	}, [rowHeight, rowVirtualizer]);

	return (
		<section className="ModsBrowserTablePane" aria-label="Mods Browser catalogue table">
			<div className="ModsBrowserVirtualShell" aria-busy={busy}>
				<div
					ref={tableScrollRef}
					className="ModsBrowserVirtualScroll"
					role="region"
					aria-label="Workshop catalogue results table"
					tabIndex={-1}
				>
					<table className="ModsBrowserVirtualTable" style={{ width: tableScrollWidth }} aria-rowcount={sortedItems.length + 1}>
						<caption className="sr-only">Workshop catalogue. Use column headers to sort results.</caption>
						<colgroup>
							{visibleColumns.map((column) => (
								<col key={column} style={{ width: getColumnWidth(config, column) }} />
							))}
							<col />
						</colgroup>
						<thead className="ModsBrowserVirtualTableHeader">
							<tr>
								{visibleColumns.map((column) => {
									const sorted = sortKey === column;
									const sortable = isSortableColumn(column);
									return (
										<th
											key={column}
											className="ModsBrowserVirtualHeaderCell"
											aria-sort={sorted ? (sortDirection === 'ascend' ? 'ascending' : 'descending') : 'none'}
										>
											{sortable ? (
												<button
													type="button"
													className="ModsBrowserVirtualHeaderButton"
													title={`Sort by ${MODS_BROWSER_COLUMN_TITLES[column]}`}
													onClick={() => onSort(column)}
												>
													<span>{MODS_BROWSER_COLUMN_TITLES[column]}</span>
													<span className="ModsBrowserVirtualSortIndicator" aria-hidden="true">
														{sorted ? (sortDirection === 'ascend' ? '▲' : '▼') : null}
													</span>
												</button>
											) : (
												<span>{MODS_BROWSER_COLUMN_TITLES[column]}</span>
											)}
										</th>
									);
								})}
								<th className="ModsBrowserVirtualFillerCell" aria-hidden="true" />
							</tr>
						</thead>
						<VirtualTableBody className="ModsBrowserVirtualTableBody" height={virtualBodyHeight} width={tableScrollWidth}>
							{renderedVirtualRows.map((virtualRow) => {
								const item = sortedItems[virtualRow.index];
								if (!item) {
									return null;
								}
								const rowSelected = item.workshopId === selectedItemId;
								return (
									<VirtualTableRow
										key={item.workshopId}
										dataIndex={virtualRow.index}
										className={`ModsBrowserVirtualRow${smallRows ? ' is-compact' : ''}${rowSelected ? ' is-selected' : ''}`}
										rowHeight={rowHeight}
										start={virtualRow.start}
										width={tableScrollWidth}
										aria-label={`Workshop item ${item.title}. Press Enter or Space to select it.`}
										aria-selected={rowSelected}
										onActivate={() => onSelect(item.workshopId)}
									>
										{visibleColumns.map((column) => {
											const cellWidth = getColumnWidth(config, column);
											return (
												<td
													key={column}
													className="ModsBrowserVirtualCell"
													data-column-title={column}
													style={{ flex: `0 0 ${cellWidth}px`, width: cellWidth }}
												>
													{CELL_RENDERERS[column](item)}
												</td>
											);
										})}
										<td className="ModsBrowserVirtualCell ModsBrowserVirtualFillerCell" aria-hidden="true" />
									</VirtualTableRow>
								);
							})}
						</VirtualTableBody>
					</table>
					{!loading && sortedItems.length === 0 ? (
						<div className="ModsBrowserVirtualEmpty" role="status" aria-live="polite">
							<strong>No Workshop items match</strong>
							<span>Clear the search, tag, or state filter to widen the catalogue.</span>
						</div>
					) : null}
					{loading ? (
						<div className="ModsBrowserVirtualEmpty" role="status" aria-live="polite">
							<strong>Loading Workshop catalogue</strong>
						</div>
					) : null}
				</div>
			</div>
		</section>
	);
}

function getNextModsBrowserSort(
	currentKey: ModsBrowserSortKey,
	currentDirection: ModsBrowserSortDirection,
	column: ModsBrowserColumnKey
): { sortKey: ModsBrowserSortKey; sortDirection: ModsBrowserSortDirection } | undefined {
	if (!isSortableColumn(column)) {
		return undefined;
	}
	if (column === currentKey) {
		return { sortDirection: currentDirection === 'ascend' ? 'descend' : 'ascend', sortKey: currentKey };
	}
	return { sortDirection: 'ascend', sortKey: column };
}

function resolveSelectedModsBrowserItem(
	selectedId: string | undefined,
	catalogueItemsById: ReadonlyMap<string, ModsBrowserItem>,
	sortedItems: readonly ModsBrowserItem[],
	items: readonly ModsBrowserItem[]
): ModsBrowserItem | undefined {
	return (
		(selectedId ? catalogueItemsById.get(selectedId) : undefined) ?? sortedItems[0] ?? items.find((item) => item.workshopId === selectedId)
	);
}

function formatModsBrowserSnapshotLabel(
	catalogue: ModsBrowserCatalogue | undefined,
	counts: ReturnType<typeof countModsBrowserItemsByState>
): string {
	if (!catalogue) {
		return 'Loading Workshop catalogue…';
	}
	return `Catalogue snapshot from ${new Date(catalogue.snapshotGeneratedAt).toLocaleString()} · ${counts.total} items · ${counts['not-subscribed']} not subscribed`;
}

interface DerivedModsBrowserItems {
	counts: ReturnType<typeof countModsBrowserItemsByState>;
	catalogueItemsById: Map<string, ModsBrowserItem>;
	availableTags: string[];
	sortedItems: ModsBrowserItem[];
	selectedItem: ModsBrowserItem | undefined;
}

function deriveModsBrowserItems(
	items: readonly ModsBrowserItem[],
	query: string,
	stateFilter: ModsBrowserStateFilter,
	tagFilter: string,
	sortKey: ModsBrowserSortKey,
	sortDirection: ModsBrowserSortDirection,
	selectedId: string | undefined
): DerivedModsBrowserItems {
	const catalogueItemsById = new Map(items.map((item) => [item.workshopId, item]));
	const filteredItems = filterModsBrowserItems(items, { query, state: stateFilter, tag: tagFilter || undefined });
	const sortedItems = sortModsBrowserItems(filteredItems, sortKey, sortDirection);
	return {
		availableTags: [...new Set(items.flatMap((item) => item.tags))].toSorted((a, b) => a.localeCompare(b)),
		catalogueItemsById,
		counts: countModsBrowserItemsByState(items),
		selectedItem: resolveSelectedModsBrowserItem(selectedId, catalogueItemsById, sortedItems, items),
		sortedItems
	};
}

export function ModsBrowserView({ appState }: ModsBrowserViewProps) {
	const { config, activeCollection, updateState } = appState;
	const [error, setError] = useState<string | undefined>();
	const [query, setQuery] = useState('');
	const [stateFilter, setStateFilter] = useState<ModsBrowserStateFilter>('all');
	const [tagFilter, setTagFilter] = useState('');
	const [sortKey, setSortKey] = useState<ModsBrowserSortKey>('updated');
	const [sortDirection, setSortDirection] = useState<ModsBrowserSortDirection>('descend');

	const {
		catalogue,
		loadCatalogue,
		loading,
		operationBusy,
		operationMessage,
		refreshMessage,
		refreshingMode,
		runOperation,
		runRefresh,
		selectedId,
		setSelectedId
	} = useModsBrowserWorkflow({ setSettingsError: setError, updateState });

	const { updateColumnVisibility, updateColumnWidth, moveColumn, updateCompactRows } = useTableViewConfigSettings({
		cloneWithSection: (currentConfig, section) => cloneConfigWithModsBrowser(currentConfig, section),
		columnKeys: MODS_BROWSER_COLUMN_KEYS,
		config,
		getSection: (currentConfig) => currentConfig.viewConfigs.modsBrowser,
		setError,
		updateState
	});

	const items = useMemo(() => catalogue?.items ?? [], [catalogue]);
	const { availableTags, catalogueItemsById, counts, selectedItem, sortedItems } = useMemo(
		() => deriveModsBrowserItems(items, query, stateFilter, tagFilter, sortKey, sortDirection, selectedId),
		[items, query, selectedId, sortDirection, sortKey, stateFilter, tagFilter]
	);
	const visibleColumns = useMemo(() => getVisibleColumns(config), [config]);
	const smallRows = !!config.viewConfigs.modsBrowser?.smallRows;

	const requestSort = useCallback(
		(column: ModsBrowserColumnKey) => {
			const nextSort = getNextModsBrowserSort(sortKey, sortDirection, column);
			if (nextSort) {
				setSortKey(nextSort.sortKey);
				setSortDirection(nextSort.sortDirection);
			}
		},
		[sortDirection, sortKey]
	);

	const snapshotLabel = formatModsBrowserSnapshotLabel(catalogue, counts);

	return (
		<main className="ModsBrowserView">
			<ModsBrowserHeader
				availableTags={availableTags}
				config={config}
				counts={counts}
				error={error}
				loading={loading}
				onColumnMove={moveColumn}
				onColumnVisibilityChange={updateColumnVisibility}
				onColumnWidthChange={updateColumnWidth}
				onCompactRowsChange={updateCompactRows}
				onQueryChange={setQuery}
				onRefresh={(mode) => void runRefresh(mode)}
				onReload={() => void loadCatalogue()}
				onStateFilterChange={setStateFilter}
				onTagFilterChange={setTagFilter}
				query={query}
				refreshMessage={refreshMessage}
				refreshingMode={refreshingMode}
				smallRows={smallRows}
				snapshotLabel={snapshotLabel}
				stateFilter={stateFilter}
				tagFilter={tagFilter}
				warnings={catalogue?.warnings ?? []}
			/>

			<div className="ModsBrowserContent">
				<ModsBrowserCatalogueTable
					busy={loading || refreshingMode !== undefined}
					config={config}
					loading={loading}
					onSelect={setSelectedId}
					onSort={requestSort}
					selectedItemId={selectedItem?.workshopId}
					smallRows={smallRows}
					sortDirection={sortDirection}
					sortKey={sortKey}
					sortedItems={sortedItems}
					visibleColumns={visibleColumns}
				/>

				<ModsBrowserInspector
					item={selectedItem}
					catalogueItemsById={catalogueItemsById}
					activeCollection={activeCollection}
					operationBusy={operationBusy}
					operationMessage={operationMessage}
					onOperation={(operation, item) => void runOperation(operation, item)}
					onSelectDependency={setSelectedId}
				/>
			</div>
		</main>
	);
}
