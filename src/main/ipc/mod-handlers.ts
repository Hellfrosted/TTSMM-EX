import type { IpcMain, MenuItemConstructorOptions, WebContents } from 'electron';
import { Menu, shell } from 'electron';
import log from 'electron-log';
import type { SteamworksStatus } from 'shared/ipc';
import { getWorkshopDependencySnapshotMetadataUpdate, type WorkshopDependencyRefreshResult } from 'shared/workshop-dependency-snapshot';

import { createModUid, ModData, ModType, SessionMods, ValidChannel } from '../../model';
import { cloneModData } from '../../model/SessionMods';
import { openExternalUrl } from '../external-links';
import { getModDetailsFromPath } from '../mod-fetcher';
import { scanModInventoryProgram } from '../mod-inventory-scan';
import { runMain } from '../runtime';
import Steamworks, { type EResult } from '../steamworks';
import { refreshWorkshopMetadata, runSteamworksAction } from '../workshop-actions';
import { fetchWorkshopDependencySnapshot } from '../workshop-dependencies';
import { registerValidatedIpcHandler, registerValidatedIpcListener } from './ipc-handler';
import { normalizeReadModMetadataRequest } from './mod-metadata-request';
import { parseModContextMenuPayload, parseReadModMetadataPayload, parseWorkshopIdPayload } from './mod-validation';

interface MainWindowProvider {
	getWebContents: () => WebContents | null;
}

type ScanModInventory = typeof scanModInventoryProgram;
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;

interface ModContextMenuRecordStore {
	get: (uid: string) => ModData | undefined;
	replace: (mods: Iterable<ModData>) => void;
}

function createModContextMenuRecordStore(): ModContextMenuRecordStore {
	let recordsByUid = new Map<string, ModData>();

	return {
		get(uid) {
			const record = recordsByUid.get(uid);
			return record ? cloneModData(record) : undefined;
		},
		replace(mods) {
			recordsByUid = new Map([...mods].map((mod) => [mod.uid, cloneModData(mod)]));
		}
	};
}

export function createDownloadModHandler(steamworks = Steamworks, getSteamStatus?: () => SteamworksStatus) {
	return async (_event: unknown, workshopID: bigint): Promise<boolean> => {
		const validatedWorkshopID = parseWorkshopIdPayload(ValidChannel.DOWNLOAD_MOD, workshopID);
		return runMain(
			runSteamworksAction(
				getSteamStatus?.(),
				`Failed to download mod ${validatedWorkshopID}`,
				(success, failure) => {
					steamworks.ugcDownloadItem(validatedWorkshopID, success, failure);
				},
				log,
				validatedWorkshopID.toString(),
				DOWNLOAD_TIMEOUT_MS
			)
		);
	};
}

export function createSubscribeModHandler(
	steamworks = Steamworks,
	getSteamStatus?: () => SteamworksStatus,
	onLateSuccess?: (workshopID: bigint) => void
) {
	return async (_event: unknown, workshopID: bigint): Promise<boolean> => {
		const validatedWorkshopID = parseWorkshopIdPayload(ValidChannel.SUBSCRIBE_MOD, workshopID);
		return runMain(
			runSteamworksAction(
				getSteamStatus?.(),
				`Failed to subscribe to mod ${validatedWorkshopID}`,
				(success, failure) => {
					steamworks.ugcSubscribe(validatedWorkshopID, success, failure);
				},
				log,
				validatedWorkshopID.toString(),
				undefined,
				onLateSuccess ? () => onLateSuccess(validatedWorkshopID) : undefined
			)
		);
	};
}

function createUnsubscribeModHandler(steamworks = Steamworks, getSteamStatus?: () => SteamworksStatus) {
	return async (_event: unknown, workshopID: bigint): Promise<boolean> => {
		const validatedWorkshopID = parseWorkshopIdPayload(ValidChannel.UNSUBSCRIBE_MOD, workshopID);
		return runMain(
			runSteamworksAction(
				getSteamStatus?.(),
				`Failed to unsubscribe from mod ${validatedWorkshopID}`,
				(success, failure) => {
					steamworks.ugcUnsubscribe(validatedWorkshopID, success, failure);
				},
				log,
				validatedWorkshopID.toString()
			)
		);
	};
}

export function createReadModMetadataHandler(
	scanInventory: ScanModInventory = scanModInventoryProgram,
	contextMenuRecords?: ModContextMenuRecordStore
) {
	let readModMetadataRequestId = 0;
	return async (
		event: { sender: WebContents },
		localDir: string | undefined,
		allKnownMods: string[],
		options?: { treatNuterraSteamBetaAsEquivalent?: boolean }
	): Promise<SessionMods> => {
		const requestId = readModMetadataRequestId + 1;
		readModMetadataRequestId = requestId;
		const validatedPayload = parseReadModMetadataPayload(
			ValidChannel.READ_MOD_METADATA,
			localDir,
			allKnownMods,
			options?.treatNuterraSteamBetaAsEquivalent
		);
		const scanRequest = normalizeReadModMetadataRequest(validatedPayload);

		try {
			const modsList = await runMain(
				scanInventory({
					knownWorkshopMods: scanRequest.knownWorkshopMods,
					localPath: scanRequest.localPath,
					progressSender: event.sender,
					treatNuterraSteamBetaAsEquivalent: scanRequest.treatNuterraSteamBetaAsEquivalent
				})
			);
			if (requestId === readModMetadataRequestId) {
				contextMenuRecords?.replace(modsList);
			}
			return new SessionMods(scanRequest.localPath, modsList);
		} catch (error) {
			log.error('Failed to get mod info:');
			log.error(error);
			throw error instanceof Error ? error : new Error(String(error));
		}
	};
}

function createSteamworksInitHandler(getSteamStatus: () => SteamworksStatus, tryInitSteamworks: () => SteamworksStatus) {
	return async (): Promise<SteamworksStatus> => {
		const status = getSteamStatus();
		if (status.inited) {
			return status;
		}
		return tryInitSteamworks();
	};
}

async function runContextMenuSteamworksAction(
	failureMessage: string,
	workshopID: bigint,
	action: (success: (result: EResult) => void, failure: (error: Error) => void) => void,
	onSuccess: () => void | Promise<void>,
	timeoutMs?: number
): Promise<void> {
	const success = await runMain(runSteamworksAction(undefined, failureMessage, action, log, workshopID.toString(), timeoutMs, onSuccess));
	if (success) {
		try {
			await onSuccess();
		} catch (error) {
			log.error('Failed to refresh Workshop metadata after action', error);
		}
	}
}

export function createContextMenuTemplate(record: ModData, mainWindowProvider: MainWindowProvider): MenuItemConstructorOptions[] {
	const template: MenuItemConstructorOptions[] = [];
	if (record.path) {
		template.push({
			label: 'Show in Explorer',
			click: () => {
				shell.openPath(record.path!).catch((error: unknown) => {
					log.error(`Failed to open mod path in Explorer. path=${record.path} error=${String(error)}`);
				});
			}
		});
	}
	if (record.workshopID) {
		const workshopID = record.workshopID;
		template.push({
			label: 'Show in Steam',
			click: () => {
				openExternalUrl(`steam://url/CommunityFilePage/${workshopID}`);
			}
		});
		template.push({
			label: 'Show in Browser',
			click: () => {
				openExternalUrl(`https://steamcommunity.com/sharedfiles/filedetails/?id=${workshopID}`);
			}
		});
		template.push({ type: 'separator' });
		let metadataUpdateRequestId = 0;
		const getUpdatedInfo = async () => {
			const requestId = metadataUpdateRequestId + 1;
			metadataUpdateRequestId = requestId;
			// eslint-disable-next-line react-doctor/async-defer-await -- stale metadata requests are detected after the refresh resolves.
			const update = await runMain(
				refreshWorkshopMetadata(record, {
					loadModDetailsFromPath: getModDetailsFromPath,
					logger: log
				})
			);
			if (requestId !== metadataUpdateRequestId) {
				return;
			}
			mainWindowProvider.getWebContents()?.send(ValidChannel.MOD_METADATA_UPDATE, createModUid(ModType.WORKSHOP, workshopID), update);
		};
		let subscriptionAction: MenuItemConstructorOptions;
		if (record.subscribed) {
			subscriptionAction = {
				label: 'Unsubscribe',
				click: () => {
					void runContextMenuSteamworksAction(
						`Failed to unsubscribe from mod ${workshopID}`,
						workshopID,
						(success, failure) => {
							Steamworks.ugcUnsubscribe(workshopID, success, failure);
						},
						() => {
							log.verbose(`Unsubscribed from ${workshopID}`);
							mainWindowProvider
								.getWebContents()
								?.send(ValidChannel.MOD_METADATA_UPDATE, createModUid(ModType.WORKSHOP, workshopID), { subscribed: false });
							return getUpdatedInfo();
						}
					);
				}
			};
		} else {
			subscriptionAction = {
				label: 'Subscribe',
				click: () => {
					void runContextMenuSteamworksAction(
						`Failed to subscribe to mod ${workshopID}`,
						workshopID,
						(success, failure) => {
							Steamworks.ugcSubscribe(workshopID, success, failure);
						},
						() => {
							log.verbose(`Subscribed to ${workshopID}`);
							mainWindowProvider
								.getWebContents()
								?.send(ValidChannel.MOD_METADATA_UPDATE, createModUid(ModType.WORKSHOP, workshopID), { subscribed: true });
							return getUpdatedInfo();
						}
					);
				}
			};
		}
		template.push({
			label: 'Steam Subscription',
			submenu: [subscriptionAction]
		});
		if (record.needsUpdate) {
			template.push({
				label: 'Update',
				click: () => {
					void runContextMenuSteamworksAction(
						`Failed to update mod ${record.workshopID}`,
						workshopID,
						(success, failure) => {
							Steamworks.ugcDownloadItem(record.workshopID!, success, failure);
						},
						() => {
							log.verbose(`Updated ${record.workshopID}`);
							return getUpdatedInfo();
						},
						DOWNLOAD_TIMEOUT_MS
					);
				}
			});
		}
	}
	return template;
}

export function createFetchWorkshopDependenciesHandler(
	mainWindowProvider: MainWindowProvider,
	workshopDependencySnapshot = fetchWorkshopDependencySnapshot
) {
	return async (_event: unknown, workshopID: bigint): Promise<WorkshopDependencyRefreshResult> => {
		const validatedWorkshopID = parseWorkshopIdPayload(ValidChannel.FETCH_WORKSHOP_DEPENDENCIES, workshopID);
		const dependencySnapshot = await runMain(workshopDependencySnapshot(validatedWorkshopID));
		const metadataUpdate = getWorkshopDependencySnapshotMetadataUpdate(dependencySnapshot);
		if (!metadataUpdate) {
			return { status: 'failed' };
		}

		mainWindowProvider
			.getWebContents()
			?.send(ValidChannel.MOD_METADATA_UPDATE, createModUid(ModType.WORKSHOP, validatedWorkshopID), metadataUpdate);

		return { status: dependencySnapshot.status };
	};
}

export function registerModHandlers(
	ipcMain: IpcMain,
	mainWindowProvider: MainWindowProvider,
	getSteamStatus: () => SteamworksStatus,
	tryInitSteamworks: () => SteamworksStatus
) {
	const contextMenuRecords = createModContextMenuRecordStore();

	registerValidatedIpcListener(ipcMain, ValidChannel.OPEN_MOD_STEAM, (_event, workshopID: bigint) => {
		const validatedWorkshopID = parseWorkshopIdPayload(ValidChannel.OPEN_MOD_STEAM, workshopID);
		openExternalUrl(`steam://url/CommunityFilePage/${validatedWorkshopID}`);
	});

	registerValidatedIpcListener(ipcMain, ValidChannel.OPEN_MOD_BROWSER, (_event, workshopID: bigint) => {
		const validatedWorkshopID = parseWorkshopIdPayload(ValidChannel.OPEN_MOD_BROWSER, workshopID);
		openExternalUrl(`https://steamcommunity.com/sharedfiles/filedetails/?id=${validatedWorkshopID}`);
	});

	const subscribeMod = createSubscribeModHandler(Steamworks, getSteamStatus, (workshopID) => {
		// Steamworks answered after the action already timed out and reported
		// failure; reconcile so inventory/catalogue state converges instead of
		// staying stale until a manual refresh (mirrors the context-menu path).
		const webContents = mainWindowProvider.getWebContents();
		webContents?.send(ValidChannel.MOD_METADATA_UPDATE, createModUid(ModType.WORKSHOP, workshopID), { subscribed: true });
		webContents?.send(ValidChannel.MOD_REFRESH_REQUESTED);
	});
	registerValidatedIpcHandler(ipcMain, ValidChannel.SUBSCRIBE_MOD, async (event, workshopID: bigint) => {
		return subscribeMod(event, workshopID);
	});

	const unsubscribeMod = createUnsubscribeModHandler(Steamworks, getSteamStatus);
	registerValidatedIpcHandler(ipcMain, ValidChannel.UNSUBSCRIBE_MOD, async (event, workshopID: bigint) => {
		return unsubscribeMod(event, workshopID);
	});

	const downloadMod = createDownloadModHandler(Steamworks, getSteamStatus);
	registerValidatedIpcHandler(ipcMain, ValidChannel.DOWNLOAD_MOD, async (event, workshopID: bigint) => {
		return downloadMod(event, workshopID);
	});

	const readModMetadata = createReadModMetadataHandler(scanModInventoryProgram, contextMenuRecords);
	registerValidatedIpcHandler(
		ipcMain,
		ValidChannel.READ_MOD_METADATA,
		async (event, localDir: string | undefined, allKnownMods: string[], options?: { treatNuterraSteamBetaAsEquivalent?: boolean }) => {
			return readModMetadata(event, localDir, allKnownMods, options);
		}
	);

	const fetchWorkshopDependencies = createFetchWorkshopDependenciesHandler(mainWindowProvider);
	registerValidatedIpcHandler(ipcMain, ValidChannel.FETCH_WORKSHOP_DEPENDENCIES, async (event, workshopID: bigint) => {
		return fetchWorkshopDependencies(event, workshopID);
	});

	const steamworksInit = createSteamworksInitHandler(getSteamStatus, tryInitSteamworks);
	registerValidatedIpcHandler(ipcMain, ValidChannel.STEAMWORKS_INITED, async () => {
		return steamworksInit();
	});

	registerValidatedIpcListener(ipcMain, ValidChannel.OPEN_MOD_CONTEXT_MENU, (_event, request: unknown) => {
		const validatedRequest = parseModContextMenuPayload(ValidChannel.OPEN_MOD_CONTEXT_MENU, request);
		const record = contextMenuRecords.get(validatedRequest.uid);
		if (!record) {
			log.warn(`Cannot open mod context menu for unknown mod ${validatedRequest.uid}`);
			return;
		}
		Menu.buildFromTemplate(createContextMenuTemplate(record, mainWindowProvider)).popup();
	});
}
