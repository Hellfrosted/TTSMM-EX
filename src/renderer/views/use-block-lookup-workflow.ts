import type { AppState } from 'model';
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'react';
import api from 'renderer/Api';
import {
	fetchBlockLookupBootstrap,
	fetchBlockLookupSearch,
	getBlockLookupBootstrapCacheData,
	invalidateBlockLookupSearchQueries,
	setBlockLookupBootstrapQueryData,
	useBuildBlockLookupIndexMutation
} from 'renderer/block-lookup-cache';
import {
	collectBlockLookupModSources,
	createBlockLookupBuildRequest,
	createBlockLookupWorkspaceSessionState,
	reduceBlockLookupWorkspaceSession
} from 'renderer/block-lookup-workspace';
import { useNotifications } from 'renderer/hooks/collections/useNotifications';
import { measurePerfAsync } from 'renderer/perf';
import { formatErrorMessage } from 'renderer/util/error-message';

type BlockLookupWorkflowAppState = Pick<AppState, 'config' | 'mods'>;

type SessionDispatcher = (event: Parameters<typeof reduceBlockLookupWorkspaceSession>[1]) => void;

function useBlockLookupSearchLifecycle({
	dispatchSessionEvent,
	openNotification,
	query,
	indexRunStatus,
	onBootstrapSettings
}: {
	dispatchSessionEvent: SessionDispatcher;
	openNotification: ReturnType<typeof useNotifications>['openNotification'];
	query: string;
	indexRunStatus: ReturnType<typeof createBlockLookupWorkspaceSessionState>['indexRunStatus'];
	onBootstrapSettings: (settings: ReturnType<typeof createBlockLookupWorkspaceSessionState>['settings']) => void;
}) {
	const searchRequestIdRef = useRef(0);
	const skippedInitialSearchEffectRef = useRef(false);
	const queryRef = useRef(query);
	useLayoutEffect(() => {
		queryRef.current = query;
	}, [query]);

	const refreshResults = useCallback(
		async (nextQuery: string) => {
			const requestId = searchRequestIdRef.current + 1;
			searchRequestIdRef.current = requestId;
			dispatchSessionEvent({ type: 'search-started', requestId });
			try {
				const result = await measurePerfAsync('blockLookup.search.ipc', () => fetchBlockLookupSearch({ query: nextQuery }), {
					queryLength: nextQuery.length
				});
				dispatchSessionEvent({ type: 'search-completed', requestId, result });
			} catch (error) {
				if (requestId !== searchRequestIdRef.current) return;
				api.logger.error(error);
				openNotification(
					{ message: 'Block lookup search failed', description: formatErrorMessage(error), placement: 'topRight', duration: 3 },
					'error'
				);
			} finally {
				if (requestId === searchRequestIdRef.current) dispatchSessionEvent({ type: 'search-finished', requestId });
			}
		},
		[dispatchSessionEvent, openNotification]
	);

	useEffect(() => {
		let cancelled = false;
		void (async () => {
			try {
				const [nextSettings, nextStats] = await fetchBlockLookupBootstrap();
				if (cancelled) return;
				dispatchSessionEvent({ type: 'bootstrap-loaded', settings: nextSettings, stats: nextStats });
				onBootstrapSettings(nextSettings);
				await refreshResults(queryRef.current);
			} catch (error) {
				if (cancelled) return;
				api.logger.error(error);
				openNotification(
					{ message: 'Could not load block lookup', description: formatErrorMessage(error), placement: 'topRight', duration: null },
					'error'
				);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [dispatchSessionEvent, onBootstrapSettings, openNotification, refreshResults]);

	useEffect(() => {
		if (!skippedInitialSearchEffectRef.current) {
			skippedInitialSearchEffectRef.current = true;
			return undefined;
		}
		const timeoutId = window.setTimeout(() => void refreshResults(query), 180);
		return () => window.clearTimeout(timeoutId);
	}, [query, refreshResults]);

	useEffect(
		() => api.onBlockLookupIndexProgress((progress) => dispatchSessionEvent({ type: 'build-index-progressed', progress })),
		[dispatchSessionEvent]
	);

	useEffect(() => {
		if (!indexRunStatus || indexRunStatus.phase === 'running') return undefined;
		const timeoutId = window.setTimeout(
			() => dispatchSessionEvent({ type: 'build-index-status-cleared' }),
			indexRunStatus.phase === 'success' ? 5000 : 8000
		);
		return () => window.clearTimeout(timeoutId);
	}, [dispatchSessionEvent, indexRunStatus]);

	return { refreshResults };
}

interface BlockLookupWorkflowOptions {
	appState: BlockLookupWorkflowAppState;
}

type BlockLookupSessionState = ReturnType<typeof createBlockLookupWorkspaceSessionState>;
type BlockLookupSettings = BlockLookupSessionState['settings'];
type BlockLookupOpenNotification = ReturnType<typeof useNotifications>['openNotification'];
type BlockLookupBuildRequest = ReturnType<typeof createBlockLookupBuildRequest>;
type BlockLookupSavedSettingsRef = { current: BlockLookupSettings };

function useBlockLookupSettingsActions({
	dispatchSessionEvent,
	openNotification,
	sessionState,
	workshopRoot
}: {
	dispatchSessionEvent: SessionDispatcher;
	openNotification: BlockLookupOpenNotification;
	sessionState: BlockLookupSessionState;
	workshopRoot: string;
}) {
	const settingsWorkshopRoot = sessionState.settings.workshopRoot;
	const settingsWriteQueue = useRef(Promise.resolve());
	const savedSettingsRef = useRef(sessionState.settings);
	const previewToggleRevision = useRef(0);
	const onBootstrapSettings = useCallback((nextSettings: BlockLookupSettings) => {
		savedSettingsRef.current = nextSettings;
	}, []);
	const saveSettings = useCallback((requested: BlockLookupSettings) => {
		const result = settingsWriteQueue.current.then(async () => {
			const saved = await api.saveBlockLookupSettings(requested);
			savedSettingsRef.current = saved;
			return saved;
		});
		settingsWriteQueue.current = result.then(
			() => undefined,
			() => undefined
		);
		return result;
	}, []);

	const applySavedBlockLookupSettings = useCallback(
		(baseState: BlockLookupSessionState, nextSettings: Awaited<ReturnType<typeof saveSettings>>, requested: BlockLookupSettings) => {
			const settingsState = reduceBlockLookupWorkspaceSession(baseState, {
				type: 'settings-saved',
				settings: nextSettings,
				requested
			});
			dispatchSessionEvent({ type: 'settings-saved', settings: nextSettings, requested });
			const cached = getBlockLookupBootstrapCacheData();
			setBlockLookupBootstrapQueryData([nextSettings, cached ? cached[1] : settingsState.stats]);
			return settingsState;
		},
		[dispatchSessionEvent]
	);

	const handleSaveSettings = useCallback(
		async (notify = true) => {
			try {
				const requested = { workshopRoot, renderedPreviewsEnabled: sessionState.renderedPreviewsEnabled };
				const nextSettings = await saveSettings(requested);
				applySavedBlockLookupSettings(sessionState, nextSettings, requested);
				if (notify) {
					openNotification(
						{
							message: 'Block lookup path saved',
							description: nextSettings.workshopRoot || 'Workshop root cleared.',
							placement: 'topRight',
							duration: 2
						},
						'success'
					);
				}
			} catch (error) {
				api.logger.error(error);
				openNotification(
					{
						message: 'Could not save block lookup path',
						description: formatErrorMessage(error),
						placement: 'topRight',
						duration: 3
					},
					'error'
				);
			}
		},
		[applySavedBlockLookupSettings, openNotification, saveSettings, sessionState, workshopRoot]
	);

	useEffect(() => {
		if (settingsWorkshopRoot === workshopRoot) {
			return undefined;
		}
		const timeoutId = window.setTimeout(() => {
			void handleSaveSettings(false);
		}, 600);
		return () => {
			window.clearTimeout(timeoutId);
		};
	}, [handleSaveSettings, settingsWorkshopRoot, workshopRoot]);

	const setRenderedPreviewsEnabled = useCallback(
		(nextRenderedPreviewsEnabled: boolean) => {
			const revision = ++previewToggleRevision.current;
			dispatchSessionEvent({
				type: 'rendered-previews-enabled-changed',
				renderedPreviewsEnabled: nextRenderedPreviewsEnabled
			});
			void (async () => {
				try {
					const requested = {
						workshopRoot,
						renderedPreviewsEnabled: nextRenderedPreviewsEnabled
					};
					const nextSettings = await saveSettings(requested);
					const optimisticState = {
						...sessionState,
						renderedPreviewsEnabled: nextRenderedPreviewsEnabled
					};
					applySavedBlockLookupSettings(optimisticState, nextSettings, requested);
				} catch (error) {
					api.logger.error(error);
					await settingsWriteQueue.current;
					if (previewToggleRevision.current === revision) {
						dispatchSessionEvent({
							type: 'rendered-previews-enabled-changed',
							renderedPreviewsEnabled: savedSettingsRef.current.renderedPreviewsEnabled
						});
					}
					openNotification(
						{
							message: 'Could not save rendered preview setting',
							description: formatErrorMessage(error),
							placement: 'topRight',
							duration: 3
						},
						'error'
					);
				}
			})();
		},
		[applySavedBlockLookupSettings, dispatchSessionEvent, openNotification, saveSettings, sessionState, workshopRoot]
	);

	return { handleSaveSettings, onBootstrapSettings, savedSettingsRef, setRenderedPreviewsEnabled };
}

function useBlockLookupWorkshopRootActions({
	buildRequest,
	dispatchSessionEvent,
	openNotification
}: {
	buildRequest: (forceRebuild?: boolean) => BlockLookupBuildRequest;
	dispatchSessionEvent: SessionDispatcher;
	openNotification: BlockLookupOpenNotification;
}) {
	const handleBrowseWorkshopRoot = useCallback(async () => {
		try {
			const selectedPath = await api.selectPath(true, 'Select TerraTech workshop content folder');
			if (selectedPath) {
				dispatchSessionEvent({
					type: 'workshop-root-changed',
					workshopRoot: selectedPath
				});
			}
		} catch (error) {
			api.logger.error(error);
			openNotification(
				{
					message: 'Could not open the file picker',
					description: formatErrorMessage(error),
					placement: 'topRight',
					duration: 3
				},
				'error'
			);
		}
	}, [dispatchSessionEvent, openNotification]);

	const handleAutoDetectWorkshopRoot = useCallback(
		async (options?: { notifyMissing?: boolean }) => {
			try {
				const detectedRoot = await api.autoDetectBlockLookupWorkshopRoot(buildRequest(false));
				if (!detectedRoot) {
					if (options?.notifyMissing !== false) {
						openNotification(
							{
								message: 'Workshop root not found',
								description: 'No TerraTech workshop content folder was detected from the loaded mods or Steam libraries.',
								placement: 'topRight',
								duration: 3
							},
							'warn'
						);
					}
					return false;
				}
				dispatchSessionEvent({
					type: 'workshop-root-changed',
					workshopRoot: detectedRoot
				});
				return true;
			} catch (error) {
				api.logger.error(error);
				openNotification(
					{
						message: 'Auto-detect failed',
						description: formatErrorMessage(error),
						placement: 'topRight',
						duration: 3
					},
					'error'
				);
				return false;
			}
		},
		[buildRequest, dispatchSessionEvent, openNotification]
	);

	const handleFindWorkshopRoot = useCallback(async () => {
		const detected = await handleAutoDetectWorkshopRoot({
			notifyMissing: false
		});
		if (!detected) {
			await handleBrowseWorkshopRoot();
		}
	}, [handleAutoDetectWorkshopRoot, handleBrowseWorkshopRoot]);

	return { handleBrowseWorkshopRoot, handleFindWorkshopRoot };
}

function useBlockLookupBuildActions({
	buildRequest,
	dispatchSessionEvent,
	modSources,
	openNotification,
	query,
	refreshResults,
	savedSettingsRef
}: {
	buildRequest: (forceRebuild?: boolean) => BlockLookupBuildRequest;
	dispatchSessionEvent: SessionDispatcher;
	modSources: ReturnType<typeof collectBlockLookupModSources>;
	openNotification: BlockLookupOpenNotification;
	query: string;
	refreshResults: (nextQuery: string) => Promise<void>;
	savedSettingsRef: BlockLookupSavedSettingsRef;
}) {
	const buildIndexMutation = useBuildBlockLookupIndexMutation();

	const handleBuildIndex = useCallback(
		async (forceRebuild = false) => {
			dispatchSessionEvent({ type: 'build-index-started', forceRebuild });
			try {
				const request = buildRequest(forceRebuild);
				const result = await measurePerfAsync('blockLookup.buildIndex.ipc', () => buildIndexMutation.mutateAsync(request), {
					forceRebuild,
					modSources: modSources.length
				});
				dispatchSessionEvent({
					type: 'build-index-completed',
					forceRebuild,
					result
				});
				setBlockLookupBootstrapQueryData([getBlockLookupBootstrapCacheData()?.[0] ?? savedSettingsRef.current, result.stats]);
				await invalidateBlockLookupSearchQueries();
				await refreshResults(query);
				openNotification(
					{
						message: forceRebuild ? 'Block index rebuilt' : 'Block index updated',
						description: result.stats.renderedPreviewsEnabled
							? `${result.stats.blocks} blocks indexed from ${result.stats.sources} sources. ${result.stats.renderedPreviews} previews rendered, ${result.stats.unavailablePreviews} unavailable.`
							: `${result.stats.blocks} blocks indexed from ${result.stats.sources} sources.`,
						placement: 'topRight',
						duration: 2
					},
					'success'
				);
			} catch (error) {
				api.logger.error(error);
				dispatchSessionEvent({
					type: 'build-index-failed',
					forceRebuild,
					message: formatErrorMessage(error)
				});
				openNotification(
					{
						message: 'Block index update failed',
						description: formatErrorMessage(error),
						placement: 'topRight',
						duration: 4
					},
					'error'
				);
			}
		},
		[buildIndexMutation, buildRequest, dispatchSessionEvent, modSources.length, openNotification, query, refreshResults, savedSettingsRef]
	);

	return { handleBuildIndex };
}

function useBlockLookupSelectionActions({ dispatchSessionEvent }: { dispatchSessionEvent: SessionDispatcher }) {
	const selectAllVisibleRows = useCallback(
		(orderedRowKeys: string[]) => {
			dispatchSessionEvent({ type: 'selection-all-requested', orderedRowKeys });
		},
		[dispatchSessionEvent]
	);

	const selectBlockLookupRow = useCallback(
		(rowKey: string, selection: { range: boolean; toggle: boolean }, orderedRowKeys: string[]) => {
			dispatchSessionEvent({
				type: 'selection-row-requested',
				rowKey,
				orderedRowKeys,
				range: selection.range,
				toggle: selection.toggle
			});
		},
		[dispatchSessionEvent]
	);

	const selectSingleBlockLookupRow = useCallback(
		(rowKey?: string) => {
			dispatchSessionEvent({ type: 'selection-single-requested', rowKey });
		},
		[dispatchSessionEvent]
	);

	const setQuery = useCallback(
		(nextQuery: string) => {
			dispatchSessionEvent({ type: 'query-changed', query: nextQuery });
		},
		[dispatchSessionEvent]
	);

	const setSelectedFilterMods = useCallback(
		(selectedMods: string[]) => {
			dispatchSessionEvent({
				type: 'selected-filter-mods-changed',
				selectedMods
			});
		},
		[dispatchSessionEvent]
	);

	const setWorkshopRoot = useCallback(
		(nextWorkshopRoot: string) => {
			dispatchSessionEvent({
				type: 'workshop-root-changed',
				workshopRoot: nextWorkshopRoot
			});
		},
		[dispatchSessionEvent]
	);

	const syncSelectionCopyOrder = useCallback(
		(orderedRowKeys: string[]) => {
			dispatchSessionEvent({
				type: 'selection-copy-order-changed',
				orderedRowKeys
			});
		},
		[dispatchSessionEvent]
	);

	return {
		selectAllVisibleRows,
		selectBlockLookupRow,
		selectSingleBlockLookupRow,
		setQuery,
		setSelectedFilterMods,
		setWorkshopRoot,
		syncSelectionCopyOrder
	};
}

export function useBlockLookupWorkflow({ appState }: BlockLookupWorkflowOptions) {
	const { openNotification } = useNotifications();
	const [sessionState, dispatchSessionEvent] = useReducer(reduceBlockLookupWorkspaceSession, createBlockLookupWorkspaceSessionState());
	const {
		availableModFilters,
		filteredRows,
		loadingResults,
		query,
		renderedPreviewsEnabled,
		selectedFilterMods,
		selectedRecord,
		selectedRowKey,
		selectedRowKeys,
		selectedRowKeysInCopyOrder,
		settings,
		stats,
		workshopRoot,
		indexRunStatus
	} = sessionState;
	const buildingIndex = indexRunStatus?.phase === 'running';
	const { config: appConfig, mods } = appState;
	const { gameExec } = appConfig;
	const modSources = useMemo(() => collectBlockLookupModSources({ mods }), [mods]);
	const { onBootstrapSettings, savedSettingsRef, setRenderedPreviewsEnabled } = useBlockLookupSettingsActions({
		dispatchSessionEvent,
		openNotification,
		sessionState,
		workshopRoot
	});
	const { refreshResults } = useBlockLookupSearchLifecycle({
		dispatchSessionEvent,
		openNotification,
		query,
		indexRunStatus,
		onBootstrapSettings
	});
	const buildRequest = useCallback(
		(forceRebuild = false) => createBlockLookupBuildRequest({ gameExec }, workshopRoot, modSources, forceRebuild, renderedPreviewsEnabled),
		[gameExec, modSources, renderedPreviewsEnabled, workshopRoot]
	);
	const { handleBrowseWorkshopRoot, handleFindWorkshopRoot } = useBlockLookupWorkshopRootActions({
		buildRequest,
		dispatchSessionEvent,
		openNotification
	});
	const { handleBuildIndex } = useBlockLookupBuildActions({
		buildRequest,
		dispatchSessionEvent,
		modSources,
		openNotification,
		query,
		refreshResults,
		savedSettingsRef
	});
	const {
		selectAllVisibleRows,
		selectBlockLookupRow,
		selectSingleBlockLookupRow,
		setQuery,
		setSelectedFilterMods,
		setWorkshopRoot,
		syncSelectionCopyOrder
	} = useBlockLookupSelectionActions({ dispatchSessionEvent });

	return {
		availableModFilters,
		buildingIndex,
		handleBrowseWorkshopRoot,
		handleFindWorkshopRoot,
		handleBuildIndex,
		indexRunStatus,
		loadingResults,
		modSources,
		openNotification,
		query,
		renderedPreviewsEnabled,
		refreshResults,
		rows: filteredRows,
		selectAllVisibleRows,
		selectBlockLookupRow,
		selectSingleBlockLookupRow,
		selectedRecord,
		selectedFilterMods,
		selectedRowKey,
		selectedRowKeys,
		selectedRowKeysInCopyOrder,
		setQuery,
		setRenderedPreviewsEnabled,
		setSelectedFilterMods,
		setWorkshopRoot,
		syncSelectionCopyOrder,
		settings,
		stats,
		workshopRoot
	};
}
