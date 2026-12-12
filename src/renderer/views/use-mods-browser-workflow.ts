import type { AppState } from 'model/AppState';
import { parseWorkshopModUid } from 'model/Mod';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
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

// Steam may still be downloading right after a successful subscribe, so the
// immediate inventory scan can miss the files; recheck once after this delay.
const SUBSCRIBE_DOWNLOAD_RECHECK_MS = 15_000;

const OPERATION_EXECUTORS: Record<ModsBrowserOperation, (workshopId: bigint) => Promise<boolean>> = {
	download: (workshopId) => api.downloadMod(workshopId),
	subscribe: (workshopId) => api.subscribeMod(workshopId),
	unsubscribe: (workshopId) => api.unsubscribeMod(workshopId)
};

type ApplyCatalogue = (catalogue: ModsBrowserCatalogue) => void;
type SetSettingsError = (message: string) => void;

interface CatalogueFetchDeps {
	isCurrent: () => boolean;
	applyCatalogue: ApplyCatalogue;
	setSettingsError: SetSettingsError;
}

async function fetchAndApplyCatalogue(deps: CatalogueFetchDeps, fetchCatalogue: () => Promise<ModsBrowserCatalogue>): Promise<void> {
	try {
		const result = await fetchCatalogue();
		if (deps.isCurrent()) {
			deps.applyCatalogue(result);
		}
	} catch (loadError) {
		if (deps.isCurrent()) {
			deps.setSettingsError(formatErrorMessage(loadError));
		}
	}
}

async function refreshModsBrowserCatalogue(
	deps: CatalogueFetchDeps & {
		mode: ModsBrowserRefreshMode;
		setRefreshingMode: Dispatch<SetStateAction<ModsBrowserRefreshMode | undefined>>;
		setRefreshMessage: Dispatch<SetStateAction<string | undefined>>;
	}
): Promise<void> {
	deps.setRefreshingMode(deps.mode);
	deps.setSettingsError('');
	try {
		const result = await api.refreshModsBrowserCatalogue({ mode: deps.mode });
		if (!deps.isCurrent()) {
			return;
		}
		deps.applyCatalogue(result.catalogue);
		deps.setRefreshMessage(result.message);
	} catch (refreshError) {
		if (deps.isCurrent()) {
			deps.setSettingsError(formatErrorMessage(refreshError));
		}
	} finally {
		if (deps.isCurrent()) {
			deps.setRefreshingMode(undefined);
		}
	}
}

async function executeModsBrowserOperationAction(deps: {
	operation: ModsBrowserOperation;
	item: ModsBrowserItem;
	updateState: AppState['updateState'];
	loadCatalogue: () => Promise<void>;
	scheduleDelayedReload: () => void;
	setOperationMessage: Dispatch<SetStateAction<string | undefined>>;
}): Promise<void> {
	try {
		const succeeded = await OPERATION_EXECUTORS[deps.operation](BigInt(deps.item.workshopId));
		if (!succeeded) {
			deps.setOperationMessage(OPERATION_FAILURE_MESSAGES[deps.operation]);
			return;
		}
		// Re-scan the shared mod inventory so Collections picks the item up
		// (subscribe/download) or drops it (unsubscribe) without a manual
		// refresh. Downloads also recheck delayed, like subscribes, because
		// files may settle after the immediate scan.
		deps.updateState({ forceReloadMods: true, loadingMods: true });
		await deps.loadCatalogue();
		if (deps.operation !== 'unsubscribe') {
			deps.scheduleDelayedReload();
		}
		deps.setOperationMessage(OPERATION_SUCCESS_MESSAGES[deps.operation](deps.item.title));
	} catch (operationError) {
		deps.setOperationMessage(formatErrorMessage(operationError));
	}
}

interface UseModsBrowserWorkflowOptions {
	updateState: AppState['updateState'];
	setSettingsError: SetSettingsError;
}

// fallow-ignore-next-line added-suppression
// fallow-ignore-next-line complexity -- workflow hook composition; load, refresh, and operation bodies are extracted to the helpers above.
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
	const delayedReloadTimer = useRef<number | undefined>(undefined);

	// Every catalogue fetch (initial load, manual reload, refresh, and the
	// post-operation reload) shares one generation counter: only the newest
	// response may apply, so a slow earlier response cannot overwrite state
	// a newer operation already produced.
	const nextCatalogueRequestId = useCallback(() => {
		loadRequestId.current += 1;
		return loadRequestId.current;
	}, []);

	const isCurrentCatalogueRequest = useCallback((requestId: number) => () => requestId === loadRequestId.current, [loadRequestId]);

	const clearDelayedReload = useCallback(() => {
		if (delayedReloadTimer.current !== undefined) {
			window.clearTimeout(delayedReloadTimer.current);
			delayedReloadTimer.current = undefined;
		}
	}, []);

	useEffect(() => clearDelayedReload, [clearDelayedReload]);

	const applyCatalogue = useCallback((nextCatalogue: ModsBrowserCatalogue) => {
		setCatalogue(nextCatalogue);
		setSelectedId((current) =>
			current && nextCatalogue.items.some((item) => item.workshopId === current) ? current : nextCatalogue.items[0]?.workshopId
		);
	}, []);

	// Workshop metadata published from Collections (subscribe/unsubscribe
	// there) must reflect here too: this stage stays mounted across visits.
	useEffect(() => {
		return api.onModMetadataUpdate((uid, update) => {
			if (update.subscribed === undefined && update.installed === undefined) {
				return;
			}
			const workshopId = parseWorkshopModUid(uid);
			if (!workshopId) {
				return;
			}
			const workshopIdText = workshopId.toString();
			// Invalidate any in-flight catalogue fetch so its (now stale)
			// response cannot overwrite this newer metadata push.
			loadRequestId.current += 1;
			setLoading(false);
			setRefreshingMode(undefined);
			setCatalogue((current) =>
				current
					? {
							...current,
							items: current.items.map((item) =>
								item.workshopId === workshopIdText
									? {
											...item,
											installed: update.installed ?? item.installed,
											subscribed: update.subscribed ?? item.subscribed
										}
									: item
							)
						}
					: current
			);
		});
	}, []);

	const loadCatalogue = useCallback(async () => {
		const requestId = nextCatalogueRequestId();
		setLoading(true);
		setSettingsError('');
		try {
			await fetchAndApplyCatalogue({ applyCatalogue, isCurrent: isCurrentCatalogueRequest(requestId), setSettingsError }, () =>
				api.getModsBrowserCatalogue()
			);
		} finally {
			if (requestId === loadRequestId.current) {
				setLoading(false);
			}
		}
	}, [applyCatalogue, isCurrentCatalogueRequest, nextCatalogueRequestId, setSettingsError]);

	useEffect(() => {
		const loadRequestIdRef = loadRequestId;
		let cancelled = false;
		void (async () => {
			const requestId = nextCatalogueRequestId();
			const isCurrent = () => !cancelled && requestId === loadRequestIdRef.current;
			try {
				await fetchAndApplyCatalogue({ applyCatalogue, isCurrent, setSettingsError }, () => api.getModsBrowserCatalogue());
			} finally {
				if (isCurrent()) {
					setLoading(false);
				}
			}
		})();
		return () => {
			cancelled = true;
			loadRequestIdRef.current++;
		};
	}, [applyCatalogue, nextCatalogueRequestId, setSettingsError]);

	const scheduleDelayedReload = useCallback(() => {
		clearDelayedReload();
		delayedReloadTimer.current = window.setTimeout(() => {
			delayedReloadTimer.current = undefined;
			updateState({ forceReloadMods: true, loadingMods: true });
			void loadCatalogue();
		}, SUBSCRIBE_DOWNLOAD_RECHECK_MS);
	}, [clearDelayedReload, loadCatalogue, updateState]);

	const runRefresh = useCallback(
		async (mode: ModsBrowserRefreshMode) => {
			const requestId = nextCatalogueRequestId();
			await refreshModsBrowserCatalogue({
				applyCatalogue,
				isCurrent: isCurrentCatalogueRequest(requestId),
				mode,
				setRefreshingMode,
				setRefreshMessage,
				setSettingsError
			});
		},
		[applyCatalogue, isCurrentCatalogueRequest, nextCatalogueRequestId, setSettingsError]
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
				await executeModsBrowserOperationAction({
					item,
					loadCatalogue,
					operation,
					scheduleDelayedReload,
					setOperationMessage,
					updateState
				});
			} finally {
				operationPending.current = false;
				setOperationBusy(false);
			}
		},
		[loadCatalogue, scheduleDelayedReload, updateState]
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
