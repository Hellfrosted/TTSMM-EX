import type { IpcMain, WebContents } from 'electron';
import type { SteamworksStatus } from 'shared/ipc';
import { registerBlockLookupHandlers } from './block-lookup-handlers';
import { registerCollectionHandlers } from './collection-handlers';
import { registerConfigHandlers } from './config-handlers';
import { registerGameHandlers } from './game-handlers';
import { registerModHandlers } from './mod-handlers';
import { registerModsBrowserHandlers } from './mods-browser-handlers';
import { registerPopulationPoolHandlers } from './population-pool-handlers';

export interface RegisterAllIpcHandlersDeps {
	getSteamStatus: () => SteamworksStatus;
	isDevelopment: boolean;
	mainWindowProvider: { getWebContents: () => WebContents | null };
	tryInitSteamworks: () => SteamworksStatus;
	userDataPathProvider: { getUserDataPath: () => string };
}

/**
 * Registers every IPC handler with the main-process ipcMain. This is the
 * production wiring `main.ts` calls; tests drive the same function with a
 * fake ipcMain so the contract suite covers the wiring that ships.
 */
export function registerAllIpcHandlers(ipcMain: IpcMain, deps: RegisterAllIpcHandlersDeps): void {
	registerConfigHandlers(ipcMain, deps.isDevelopment, deps.userDataPathProvider);
	registerBlockLookupHandlers(ipcMain, deps.userDataPathProvider);
	registerPopulationPoolHandlers(ipcMain, deps.userDataPathProvider);
	registerCollectionHandlers(ipcMain, deps.userDataPathProvider);
	registerGameHandlers(ipcMain);
	registerModHandlers(ipcMain, deps.mainWindowProvider, deps.getSteamStatus, deps.tryInitSteamworks);
	registerModsBrowserHandlers(ipcMain, deps.getSteamStatus);
}
