import type { TableViewConfigSection } from '../hooks/use-table-view-config-settings';

interface TableColumnControlsProps<TColumn extends string> {
	groupLabel: string;
	columns: readonly TColumn[];
	titles: Record<TColumn, string>;
	config: TableViewConfigSection<TColumn> | undefined;
	onVisibilityChange: (column: TColumn, visible: boolean) => void;
	onWidthChange: (column: TColumn, width: number | undefined) => void;
	onMove: (column: TColumn, direction: -1 | 1) => void;
}

export function TableColumnControls<TColumn extends string>({
	columns,
	titles,
	config,
	onVisibilityChange,
	onWidthChange,
	onMove,
	groupLabel
}: TableColumnControlsProps<TColumn>) {
	return (
		<div className="TableColumnControls" role="group" aria-label={groupLabel}>
			{columns.map((column) => (
				<div key={column} className="TableColumnControl">
					<label>
						<input
							type="checkbox"
							checked={config?.columnActiveConfig?.[column] !== false}
							onChange={(event) => onVisibilityChange(column, event.target.checked)}
						/>
						<span>{titles[column]}</span>
					</label>
					<input
						aria-label={`Saved width for ${titles[column]} column`}
						type="number"
						min={90}
						value={config?.columnWidthConfig?.[column] ?? ''}
						placeholder="Auto"
						onChange={(event) => {
							const width = event.currentTarget.valueAsNumber;
							onWidthChange(column, Number.isFinite(width) ? width : undefined);
						}}
					/>
					<button type="button" aria-label={`Move ${titles[column]} column left`} onClick={() => onMove(column, -1)}>
						Left
					</button>
					<button type="button" aria-label={`Move ${titles[column]} column right`} onClick={() => onMove(column, 1)}>
						Right
					</button>
				</div>
			))}
		</div>
	);
}
