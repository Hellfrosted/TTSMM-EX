import type { AppState } from 'model/AppState';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ModsBrowserCatalogue, ModsBrowserItem, ModsBrowserRefreshMode } from 'shared/mods-browser';
import api from '../Api';
import { formatErrorMessage } from '../util/error-message';

export type ModsBrowserOperation = 'download' | 'subscribe' | 'unsubscribe';

const OPERATION_FAILURE_MESSAGES: Record<ModsBrowserOperation, string> = {
	download: 'Download failed. Steamworks may not be ready.',
	subscribe: 'Subscribe failed. Steamworks may not be ready.',
	unsubscribe: 'Unsubscribe failed. Steamworks may not be ready.'
};

const OPERATION_SUCCESS_MESSAGES: Record<ModsBrowserOperation, (title: string) => string> = {
	download: (title) => `Download started for ${title}.`,
	subscribe: (title) => `Subscribed to ${title}.`,
	unsubscribe: (title) => `Unsubscribed from ${title}.`
};

const OPERATION_EXECUTORS: Record<ModsBrowserOperation, (workshopId: bigint) => Promise<boolean>> = {
	download: (workshopId) => api.downloadMod(workshopId),
	subscribe: (workshopId) => api.subscribeMod(workshopId),
	unsubscribe: (workshopId) => api.unsubscribeMod(workshopId)
};

interface UseModsBrowserWorkflowOptions {
	updateState: AppState['updateState'];
	setSettingsError: (message: string) => void;
}

export function useModsBrowserWorkflow({ updateState, setSettingsError }: UseModsBrowserWorkflowOptions) {
	const [catalogue, setCatalogue] = useState<ModsBrowserCatalogue | undefined>();
	const [loading, setLoading] = useState(true);
	const [refreshingMode, setRefreshingMode] = useState<ModsBrowserRefreshMode | undefined>();
	const [refreshMessage, setRefreshMessage] = useState<string | undefined>();
	const [selectedId, setSelectedId] = useState<string | undefined>();
	const [operationBusy, setOperationBusy] = useState(false);
	const [operationMessage, setOperationMessage] = useState<string | undefined>();
	const loadRequestId = useRef(0);
	const operationPending = useRef(false);

	const applyCatalogue = useCallback((nextCatalogue: ModsBrowserCatalogue) => {
		setCatalogue(nextCatalogue);
		setSelectedId((current) =>
			current && nextCatalogue.items.some((item) => item.workshopId === current) ? current : nextCatalogue.items[0]?.workshopId
		);
	}, []);

	const loadCatalogue = useCallback(async () => {
		const requestId = ++loadRequestId.current;
		setLoading(true);
		setSettingsError('');
		try {
			const result = await api.getModsBrowserCatalogue();
			if (requestId !== loadRequestId.current) {
				return;
			}
			applyCatalogue(result);
		} catch (loadError) {
			if (requestId === loadRequestId.current) {
				setSettingsError(formatErrorMessage(loadError));
			}
		} finally {
			if (requestId === loadRequestId.current) {
				setLoading(false);
			}
		}
	}, [applyCatalogue, setSettingsError]);

	useEffect(() => {
		const loadRequestIdRef = loadRequestId;
		let cancelled = false;
		void (async () => {
			const requestId = ++loadRequestId.current;
			try {
				const result = await api.getModsBrowserCatalogue();
				if (!cancelled && requestId === loadRequestId.current) {
					applyCatalogue(result);
				}
			} catch (loadError) {
				if (!cancelled && requestId === loadRequestId.current) {
					setSettingsError(formatErrorMessage(loadError));
				}
			} finally {
				if (!cancelled && requestId === loadRequestId.current) {
					setLoading(false);
				}
			}
		})();
		return () => {
			cancelled = true;
			loadRequestIdRef.current++;
		};
	}, [applyCatalogue, setSettingsError]);

	const runRefresh = useCallback(
		async (mode: ModsBrowserRefreshMode) => {
			setRefreshingMode(mode);
			setSettingsError('');
			try {
				const result = await api.refreshModsBrowserCatalogue({ mode });
				applyCatalogue(result.catalogue);
				setRefreshMessage(result.message);
			} catch (refreshError) {
				setSettingsError(formatErrorMessage(refreshError));
			} finally {
				setRefreshingMode(undefined);
			}
		},
		[applyCatalogue, setSettingsError]
	);

	const runOperation = useCallback(
		async (operation: ModsBrowserOperation, item: ModsBrowserItem) => {
			if (operationPending.current) {
				return;
			}
			operationPending.current = true;
			setOperationBusy(true);
			setOperationMessage(undefined);
			try {
				const succeeded = await OPERATION_EXECUTORS[operation](BigInt(item.workshopId));
				if (!succeeded) {
					setOperationMessage(OPERATION_FAILURE_MESSAGES[operation]);
					return;
				}
				if (operation === 'subscribe' || operation === 'unsubscribe') {
					// Re-scan the shared mod inventory so Collections picks the
					// item up (or drops it) without a manual refresh.
					updateState({ forceReloadMods: true, loadingMods: true });
				}
				await loadCatalogue();
				setOperationMessage(OPERATION_SUCCESS_MESSAGES[operation](item.title));
			} catch (operationError) {
				setOperationMessage(formatErrorMessage(operationError));
			} finally {
				operationPending.current = false;
				setOperationBusy(false);
			}
		},
		[loadCatalogue, updateState]
	);

	return {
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
	};
}
