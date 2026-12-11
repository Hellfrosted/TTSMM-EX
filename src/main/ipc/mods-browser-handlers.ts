import type { Effect } from 'effect';
import type { IpcMain } from 'electron';
import type { SteamworksStatus } from 'shared/ipc';
import { ValidChannel } from 'shared/ipc';
import type { ModsBrowserCatalogue, ModsBrowserRefreshRequest, ModsBrowserRefreshResult } from 'shared/mods-browser';
import { getModsBrowserCatalogueProgram, refreshModsBrowserCatalogueProgram } from '../mods-browser';
import { runMain } from '../runtime';
import { registerValidatedIpcHandler } from './ipc-handler';
import { parseModsBrowserRefreshRequest } from './mods-browser-validation';

export interface ModsBrowserHandlerServices {
	getCatalogue: (steamworksReady: boolean) => Effect.Effect<ModsBrowserCatalogue>;
	refreshCatalogue: (request: ModsBrowserRefreshRequest, steamworksReady: boolean) => Effect.Effect<ModsBrowserRefreshResult>;
}

const defaultServices: ModsBrowserHandlerServices = {
	getCatalogue: (steamworksReady) => getModsBrowserCatalogueProgram(steamworksReady),
	refreshCatalogue: (request, steamworksReady) => refreshModsBrowserCatalogueProgram(request, steamworksReady)
};

function isSteamworksReady(status: SteamworksStatus): boolean {
	return status.readiness.kind === 'ready';
}

export function createGetModsBrowserCatalogueHandler(
	getSteamStatus: () => SteamworksStatus,
	services: ModsBrowserHandlerServices = defaultServices
) {
	return async (): Promise<ModsBrowserCatalogue> => {
		return runMain(services.getCatalogue(isSteamworksReady(getSteamStatus())));
	};
}

export function createRefreshModsBrowserCatalogueHandler(
	getSteamStatus: () => SteamworksStatus,
	services: ModsBrowserHandlerServices = defaultServices
) {
	return async (_event: unknown, request: unknown): Promise<ModsBrowserRefreshResult> => {
		const validatedRequest = parseModsBrowserRefreshRequest(ValidChannel.MODS_BROWSER_REFRESH, request);
		return runMain(services.refreshCatalogue(validatedRequest, isSteamworksReady(getSteamStatus())));
	};
}

export function registerModsBrowserHandlers(
	ipcMain: IpcMain,
	getSteamStatus: () => SteamworksStatus,
	services: ModsBrowserHandlerServices = defaultServices
) {
	const getCatalogue = createGetModsBrowserCatalogueHandler(getSteamStatus, services);
	registerValidatedIpcHandler(ipcMain, ValidChannel.MODS_BROWSER_CATALOGUE, async () => getCatalogue());

	const refreshCatalogue = createRefreshModsBrowserCatalogueHandler(getSteamStatus, services);
	registerValidatedIpcHandler(ipcMain, ValidChannel.MODS_BROWSER_REFRESH, async (event, request: unknown) => {
		return refreshCatalogue(event, request);
	});
}
