import type { AppConfig } from 'model/AppConfig';
import { useCallback, useEffect, useRef } from 'react';
import { normalizedOrder } from 'shared/view-config';
import api from '../Api';

export interface TableViewConfigSection<TColumn extends string> {
	columnOrder?: TColumn[];
	columnActiveConfig?: Partial<Record<TColumn, boolean>>;
	columnWidthConfig?: Partial<Record<TColumn, number>>;
	smallRows?: boolean;
}

interface UseTableViewConfigSettingsOptions<TColumn extends string> {
	config: AppConfig;
	updateState: (state: Partial<{ config: AppConfig }>) => void;
	setError: (message: string) => void;
	columnKeys: readonly TColumn[];
	getSection: (config: AppConfig) => TableViewConfigSection<TColumn> | undefined;
	cloneWithSection: (config: AppConfig, section: TableViewConfigSection<TColumn>) => AppConfig;
}

/**
 * Serialized persistence for a table view-config section (column order,
 * visibility, widths, compact rows) through the typed config IPC. Rapid
 * changes are queued so an earlier write settling late cannot resurrect
 * stale settings over a newer one.
 */
export function useTableViewConfigSettings<TColumn extends string>({
	config,
	updateState,
	setError,
	columnKeys,
	getSection,
	cloneWithSection
}: UseTableViewConfigSettingsOptions<TColumn>) {
	const configRef = useRef(config);
	const latestConfigRef = useRef(config);
	const persistedConfigRef = useRef(config);
	const configWrites = useRef(Promise.resolve());
	const pendingConfigWrites = useRef(0);
	useEffect(() => {
		latestConfigRef.current = config;
		if (pendingConfigWrites.current === 0) {
			configRef.current = config;
			persistedConfigRef.current = config;
		}
	}, [config]);

	const persistConfig = useCallback(
		(update: (config: AppConfig) => AppConfig) => {
			const nextConfig = update(configRef.current);
			configRef.current = nextConfig;
			pendingConfigWrites.current++;
			updateState({ config: nextConfig });
			configWrites.current = configWrites.current.then(async () => {
				try {
					const baseConfig = persistedConfigRef.current;
					const persistedConfig = await api.updateConfig(update(baseConfig), baseConfig);
					if (!persistedConfig) throw new Error('Could not save table settings');
					persistedConfigRef.current = persistedConfig;
				} catch (error) {
					setError(error instanceof Error ? error.message : String(error));
				} finally {
					pendingConfigWrites.current--;
					if (pendingConfigWrites.current === 0) {
						// Reconcile only this view's section into the latest config
						// instead of replacing it wholesale, so unrelated
						// in-flight edits made while the write was slow (e.g. a
						// Settings draft) are not clobbered by the completion.
						const reconciledConfig = cloneWithSection(latestConfigRef.current, getSection(persistedConfigRef.current) ?? {});
						configRef.current = reconciledConfig;
						updateState({ config: reconciledConfig });
					}
				}
			});
		},
		[cloneWithSection, getSection, setError, updateState]
	);

	const updateColumnVisibility = useCallback(
		(column: TColumn, visible: boolean) => {
			persistConfig((currentConfig) =>
				cloneWithSection(currentConfig, {
					...getSection(currentConfig),
					columnActiveConfig: {
						...getSection(currentConfig)?.columnActiveConfig,
						[column]: visible
					}
				})
			);
		},
		[cloneWithSection, getSection, persistConfig]
	);

	const updateColumnWidth = useCallback(
		(column: TColumn, width: number | undefined) => {
			persistConfig((currentConfig) => {
				const columnWidthConfig: Partial<Record<TColumn, number>> = {
					...getSection(currentConfig)?.columnWidthConfig
				};
				if (width === undefined) {
					delete columnWidthConfig[column];
				} else {
					columnWidthConfig[column] = width;
				}
				return cloneWithSection(currentConfig, {
					...getSection(currentConfig),
					columnWidthConfig
				});
			});
		},
		[cloneWithSection, getSection, persistConfig]
	);

	const moveColumn = useCallback(
		(column: TColumn, direction: -1 | 1) => {
			persistConfig((currentConfig) => {
				const currentOrder = normalizedOrder(getSection(currentConfig)?.columnOrder, columnKeys);
				const fromIndex = currentOrder.indexOf(column);
				const toIndex = fromIndex + direction;
				if (fromIndex < 0 || toIndex < 0 || toIndex >= currentOrder.length) {
					return currentConfig;
				}
				const nextOrder = [...currentOrder];
				nextOrder.splice(fromIndex, 1);
				nextOrder.splice(toIndex, 0, column);
				return cloneWithSection(currentConfig, {
					...getSection(currentConfig),
					columnOrder: nextOrder
				});
			});
		},
		[cloneWithSection, columnKeys, getSection, persistConfig]
	);

	const updateCompactRows = useCallback(
		(smallRows: boolean) => {
			persistConfig((currentConfig) =>
				cloneWithSection(currentConfig, {
					...getSection(currentConfig),
					smallRows
				})
			);
		},
		[cloneWithSection, getSection, persistConfig]
	);

	return {
		updateColumnVisibility,
		updateColumnWidth,
		moveColumn,
		updateCompactRows
	};
}
