import {
	app,
	BrowserWindow,
	type Event as ElectronEvent,
	type Extension,
	type LoadExtensionOptions,
	type Session,
	session,
	type WebContentsConsoleMessageEventParams
} from 'electron';
import log from 'electron-log';
import fs from 'fs';
import path from 'path';
import { TERRATECH_STEAM_APP_ID } from 'shared/terratech';

import { openExternalUrl } from './external-links';
import MenuBuilder from './menu';
import { resolveHtmlPath, resolvePreloadPath } from './util';

const STEAM_APP_ID = `${TERRATECH_STEAM_APP_ID}\n`;
export const MAIN_WINDOW_DEFAULT_BOUNDS = Object.freeze({
	width: 1280,
	height: 820,
	minWidth: 720,
	minHeight: 600
});

export function isAllowedDevelopmentReload(isDevelopment: boolean, currentUrl: string, targetUrl: string) {
	return isDevelopment && currentUrl !== '' && targetUrl === currentUrl;
}

interface WindowOptions {
	isDevelopment: boolean;
	onDidFinishLoad: () => void;
}

type RendererConsoleLogLevel = 'error' | 'warn' | 'info';

interface SteamAppIdFileOptions {
	isPackaged?: boolean;
	cwd?: string;
	exePath?: string;
	fsImpl?: Pick<typeof fs, 'existsSync' | 'readFileSync' | 'writeFileSync'>;
	logger?: Pick<typeof log, 'error'>;
}

interface RendererConsoleForwardOptions {
	consoleImpl?: Pick<Console, 'error' | 'warn' | 'info'>;
	logger?: Pick<typeof log, 'processMessage' | 'transports'>;
	mirrorToConsole?: boolean;
}

interface DevtoolsExtensionInstallOptions {
	chromeStoreId: string;
	downloadChromeExtension: (chromeStoreID: string, options?: { attempts?: number; forceDownload?: boolean }) => Promise<string>;
	forceDownload?: boolean;
	loadExtensionOptions?: LoadExtensionOptions;
	targetSession?: Pick<Session, 'extensions'>;
}

export function resolveSteamAppIdFilePath({
	isPackaged = app.isPackaged,
	cwd = process.cwd(),
	exePath = app.getPath('exe')
}: Pick<SteamAppIdFileOptions, 'isPackaged' | 'cwd' | 'exePath'> = {}) {
	const basePath = isPackaged ? path.dirname(exePath) : cwd;
	return path.join(basePath, 'steam_appid.txt');
}

export function ensureSteamAppIdFile(options: SteamAppIdFileOptions = {}) {
	const { fsImpl = fs, logger = log } = options;
	const steamAppIdPath = resolveSteamAppIdFilePath(options);

	try {
		if (fsImpl.existsSync(steamAppIdPath)) {
			const appID = fsImpl.readFileSync(steamAppIdPath, 'utf8');
			if (appID.toString().trim() !== TERRATECH_STEAM_APP_ID) {
				fsImpl.writeFileSync(steamAppIdPath, STEAM_APP_ID, 'utf8');
			}
		} else {
			fsImpl.writeFileSync(steamAppIdPath, STEAM_APP_ID, 'utf8');
		}
		return true;
	} catch (error) {
		logger.error(`Failed to ensure steam_appid.txt at ${steamAppIdPath}`);
		logger.error(error);
		return false;
	}
}

export async function installDevtoolsExtension({
	chromeStoreId,
	downloadChromeExtension,
	forceDownload = false,
	loadExtensionOptions,
	targetSession = session.defaultSession
}: DevtoolsExtensionInstallOptions): Promise<Extension> {
	const extensionHost = targetSession.extensions;
	const installedExtension = extensionHost.getAllExtensions().find((extension) => extension.id === chromeStoreId);

	if (!forceDownload && installedExtension) {
		return installedExtension;
	}

	const extensionFolder = await downloadChromeExtension(chromeStoreId, { forceDownload });

	if (installedExtension?.id) {
		const unloadPromise = new Promise<void>((resolve) => {
			const handler = (_event: ElectronEvent, extension: Extension) => {
				if (extension.id !== installedExtension.id) {
					return;
				}
				extensionHost.removeListener('extension-unloaded', handler);
				resolve();
			};

			extensionHost.on('extension-unloaded', handler);
		});
		extensionHost.removeExtension(installedExtension.id);
		await unloadPromise;
	}

	return extensionHost.loadExtension(extensionFolder, loadExtensionOptions);
}

async function installExtensions() {
	const [installer, { downloadChromeExtension }] = await Promise.all([
		import('electron-devtools-installer'),
		import('electron-devtools-installer/dist/downloadChromeExtension')
	]);
	const forceDownload = !!process.env.UPGRADE_EXTENSIONS;
	const extensions = [installer.REACT_DEVELOPER_TOOLS];

	try {
		const installedExtensions = await Promise.all(
			extensions.map((extension) =>
				installDevtoolsExtension({
					chromeStoreId: extension.id,
					downloadChromeExtension,
					forceDownload
				})
			)
		);
		const installedNames = installedExtensions.map((extension) => extension.name).join(', ');
		log.info(`Installed devtools extensions: ${installedNames}`);
		return installedExtensions;
	} catch (error) {
		log.error('Failed to install devtools extensions');
		log.error(error);
		return undefined;
	}
}

function resolveRendererConsoleLogLevel(level: WebContentsConsoleMessageEventParams['level']): RendererConsoleLogLevel {
	if (level === 'error') {
		return 'error';
	}
	if (level === 'warning') {
		return 'warn';
	}
	return 'info';
}

function isBrokenPipeError(error: unknown) {
	if (!(error instanceof Error)) {
		return false;
	}

	const errorCode = 'code' in error ? (error as NodeJS.ErrnoException).code : undefined;
	return errorCode === 'EPIPE' || error.message.toLowerCase().includes('broken pipe');
}

export function forwardRendererConsoleMessage(
	{ level, message, lineNumber, sourceId }: WebContentsConsoleMessageEventParams,
	{ consoleImpl = console, logger = log, mirrorToConsole = false }: RendererConsoleForwardOptions = {}
) {
	const formattedMessage = `[renderer console:${level}] ${message} (${sourceId}:${lineNumber})`;
	const logLevel = resolveRendererConsoleLogLevel(level);

	logger.processMessage(
		{
			date: new Date(),
			data: [formattedMessage],
			level: logLevel
		},
		{ transports: [logger.transports.file] }
	);

	if (!mirrorToConsole) {
		return;
	}

	try {
		consoleImpl[logLevel](formattedMessage);
	} catch (error) {
		if (!isBrokenPipeError(error)) {
			throw error;
		}
	}
}

export async function createMainWindow({ isDevelopment, onDidFinishLoad }: WindowOptions): Promise<BrowserWindow> {
	if (isDevelopment) {
		await installExtensions();
	}

	const resourcesPath = app.isPackaged ? path.join(process.resourcesPath, 'assets') : path.join(__dirname, '../../assets');
	const getAssetPath = (...paths: string[]): string => {
		return path.join(resourcesPath, ...paths);
	};

	const mainWindow = new BrowserWindow({
		show: false,
		...MAIN_WINDOW_DEFAULT_BOUNDS,
		autoHideMenuBar: process.platform !== 'darwin',
		icon: getAssetPath('icon.png'),
		webPreferences: {
			contextIsolation: true,
			sandbox: true,
			preload: resolvePreloadPath()
		}
	});

	mainWindow.loadURL(resolveHtmlPath('index.html')).catch((error: unknown) => {
		log.error(`Renderer initial load failed. error=${String(error)}`);
	});

	mainWindow.webContents.on('console-message', (event) => {
		forwardRendererConsoleMessage(event);
	});

	mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
		log.error(`Renderer failed to load. code=${errorCode} description=${errorDescription} url=${validatedURL} mainFrame=${isMainFrame}`);
	});

	mainWindow.webContents.on('preload-error', (_event, preloadPath, error) => {
		log.error(`Preload failed at ${preloadPath}`);
		log.error(error);
	});

	mainWindow.webContents.on('render-process-gone', (_event, details) => {
		log.error(`Renderer process gone. reason=${details.reason} exitCode=${details.exitCode}`);
	});

	mainWindow.once('ready-to-show', () => {
		if (process.env.START_MINIMIZED) {
			mainWindow.minimize();
		} else {
			mainWindow.show();
			mainWindow.focus();
		}
	});

	const menuBuilder = new MenuBuilder(mainWindow);
	menuBuilder.buildMenu();
	if (process.platform !== 'darwin') {
		mainWindow.setMenuBarVisibility(false);
	}

	mainWindow.webContents.setWindowOpenHandler(({ url }) => {
		openExternalUrl(url);
		return { action: 'deny' };
	});
	mainWindow.webContents.on('will-navigate', (event, url) => {
		if (!isAllowedDevelopmentReload(isDevelopment, mainWindow.webContents.getURL(), url)) event.preventDefault();
	});

	mainWindow.webContents.on('did-finish-load', () => {
		const name = 'TTSMM-EX';
		log.info(`App Version: ${app.getVersion()}`);
		log.info(`App Name: ${app.getName()}`);
		mainWindow.setTitle(`${name} v${app.getVersion()}`);
		ensureSteamAppIdFile();
		onDidFinishLoad();
		if (!isDevelopment && process.env.TTSMM_EX_DISABLE_AUTO_UPDATES !== '1') {
			void import('./updater').then(({ checkForStartupUpdates }) => checkForStartupUpdates()).catch(log.error);
		}
	});

	return mainWindow;
}
