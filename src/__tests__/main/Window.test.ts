import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
	ensureSteamAppIdFile,
	forwardRendererConsoleMessage,
	installDevtoolsExtension,
	isAllowedDevelopmentReload,
	resolveSteamAppIdFilePath
} from '../../main/window';
import { createTempDir } from './test-utils';

describe('window helpers', () => {
	it('allows only same-document development reloads', () => {
		expect(isAllowedDevelopmentReload(true, 'http://localhost:5173/', 'http://localhost:5173/')).toBe(true);
		expect(isAllowedDevelopmentReload(true, 'http://localhost:5173/', 'https://example.com/')).toBe(false);
		expect(isAllowedDevelopmentReload(false, 'http://localhost:5173/', 'http://localhost:5173/')).toBe(false);
	});
	let tempDir: string;

	beforeEach(() => {
		tempDir = createTempDir('ttsmm-window-test-');
	});

	it('resolves the packaged steam_appid.txt beside the executable', () => {
		const exePath = path.join(tempDir, 'TerraTechSteamModManagerEX.exe');

		expect(resolveSteamAppIdFilePath({ isPackaged: true, exePath })).toBe(path.join(tempDir, 'steam_appid.txt'));
	});

	it('writes steam_appid.txt beside the packaged executable', () => {
		const exePath = path.join(tempDir, 'TerraTechSteamModManagerEX.exe');
		const steamAppIdPath = path.join(tempDir, 'steam_appid.txt');

		expect(ensureSteamAppIdFile({ isPackaged: true, exePath })).toBe(true);
		expect(fs.readFileSync(steamAppIdPath, 'utf8')).toBe('285920\n');
	});

	it('rewrites malformed steam_appid.txt contents instead of accepting a prefix match', () => {
		const exePath = path.join(tempDir, 'TerraTechSteamModManagerEX.exe');
		const steamAppIdPath = path.join(tempDir, 'steam_appid.txt');
		fs.writeFileSync(steamAppIdPath, '285920 junk', 'utf8');

		expect(ensureSteamAppIdFile({ isPackaged: true, exePath })).toBe(true);
		expect(fs.readFileSync(steamAppIdPath, 'utf8')).toBe('285920\n');
	});

	it('returns false instead of throwing when steam_appid.txt cannot be written', () => {
		const logger = {
			error: vi.fn<(...args: unknown[]) => void>()
		};
		const fsImpl = {
			existsSync: vi.fn<(path: unknown) => boolean>(() => false),
			readFileSync: vi.fn<(path: unknown, encoding: string) => string>(),
			writeFileSync: vi.fn<(path: unknown, data: unknown, encoding: string) => void>(() => {
				throw new Error('permission denied');
			})
		};

		expect(
			ensureSteamAppIdFile({
				isPackaged: true,
				exePath: path.join(tempDir, 'TerraTechSteamModManagerEX.exe'),
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- fs stub implements only the exists/read/write utf8 surface ensureSteamAppIdFile uses; the full fs overload set cannot be mocked statically.
				fsImpl: fsImpl as never,
				logger
			})
		).toBe(false);
		expect(logger.error).toHaveBeenCalled();
	});

	it('reuses an already loaded devtools extension without deprecated session APIs', async () => {
		const loadedExtension = { id: 'react-devtools', name: 'React Developer Tools' };
		const extensionHost = {
			getAllExtensions: vi.fn<() => { id: string; name: string }[]>(() => [loadedExtension]),
			loadExtension: vi.fn<(path: string, options?: unknown) => Promise<{ id: string; name: string }>>(),
			on: vi.fn<(event: string, listener: (...args: unknown[]) => void) => void>(),
			removeExtension: vi.fn<(id: string) => Promise<{ id: string; name: string }>>(),
			removeListener: vi.fn<(event: string, listener: (...args: unknown[]) => void) => void>()
		};
		const downloadChromeExtension = vi.fn<(chromeStoreID: string, options?: { forceDownload?: boolean }) => Promise<string>>();

		await expect(
			installDevtoolsExtension({
				chromeStoreId: 'react-devtools',
				downloadChromeExtension,
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub session exposes only the extensions host used by installDevtoolsExtension.
				targetSession: { extensions: extensionHost } as never
			})
		).resolves.toBe(loadedExtension);

		expect(downloadChromeExtension).not.toHaveBeenCalled();
		expect(extensionHost.loadExtension).not.toHaveBeenCalled();
	});

	it('loads a downloaded devtools extension through the extensions API', async () => {
		const loadedExtension = { id: 'react-devtools', name: 'React Developer Tools' };
		const extensionHost = {
			getAllExtensions: vi.fn<() => { id: string; name: string }[]>(() => []),
			loadExtension: vi.fn<(path: string) => Promise<{ id: string; name: string }>>(async () => loadedExtension),
			on: vi.fn<(event: string, listener: (...args: unknown[]) => void) => void>(),
			removeExtension: vi.fn<(id: string) => Promise<{ id: string; name: string }>>(),
			removeListener: vi.fn<(event: string, listener: (...args: unknown[]) => void) => void>()
		};
		const downloadChromeExtension = vi.fn<(chromeStoreID: string, options?: { forceDownload?: boolean }) => Promise<string>>(async () =>
			path.join(tempDir, 'react-devtools')
		);

		await expect(
			installDevtoolsExtension({
				chromeStoreId: 'react-devtools',
				downloadChromeExtension,
				forceDownload: true,
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub session exposes only the extensions host used by installDevtoolsExtension.
				targetSession: { extensions: extensionHost } as never
			})
		).resolves.toBe(loadedExtension);

		expect(downloadChromeExtension).toHaveBeenCalledWith('react-devtools', { forceDownload: true });
		expect(extensionHost.loadExtension).toHaveBeenCalledWith(path.join(tempDir, 'react-devtools'), undefined);
	});

	it('swallows broken pipe errors while mirroring renderer console output', () => {
		const fileTransport = vi.fn<(message: unknown) => void>();
		const logger = {
			processMessage: vi.fn<(message: unknown, options?: unknown) => void>(),
			transports: {
				file: fileTransport
			}
		};
		const consoleError = new Error('broken pipe');
		Object.assign(consoleError, { code: 'EPIPE' });
		const consoleImpl = {
			error: vi.fn<(...args: unknown[]) => void>(),
			warn: vi.fn<(...args: unknown[]) => void>(),
			info: vi.fn<(...args: unknown[]) => void>(() => {
				throw consoleError;
			})
		};

		expect(() =>
			forwardRendererConsoleMessage(
				{
					level: 'info',
					message: 'Renderer booted',
					lineNumber: 27,
					sourceId: 'renderer.js'
				},
				{
					consoleImpl,
					logger,
					mirrorToConsole: true
				}
			)
		).not.toThrow();
		expect(logger.processMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				data: ['[renderer console:info] Renderer booted (renderer.js:27)'],
				level: 'info'
			}),
			{ transports: [fileTransport] }
		);
	});

	it('rethrows unexpected console mirroring failures', () => {
		const consoleImpl = {
			error: vi.fn<(...args: unknown[]) => void>(),
			warn: vi.fn<(...args: unknown[]) => void>(() => {
				throw new Error('permission denied');
			}),
			info: vi.fn<(...args: unknown[]) => void>()
		};

		expect(() =>
			forwardRendererConsoleMessage(
				{
					level: 'warning',
					message: 'Renderer warning',
					lineNumber: 15,
					sourceId: 'renderer.js'
				},
				{
					consoleImpl,
					mirrorToConsole: true
				}
			)
		).toThrow('permission denied');
	});
});
