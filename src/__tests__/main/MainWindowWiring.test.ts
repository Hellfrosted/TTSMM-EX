import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

const electronMock = vi.hoisted(() => {
	const instances: MockBrowserWindow[] = [];

	class MockBrowserWindow {
		options: Record<string, unknown>;
		loadURL = vi.fn<() => Promise<void>>(() => Promise.resolve());
		show = vi.fn<() => void>();
		focus = vi.fn<() => void>();
		minimize = vi.fn<() => void>();
		setMenuBarVisibility = vi.fn<(visible: boolean) => void>();
		setTitle = vi.fn<(title: string) => void>();
		onceHandlers = new Map<string, () => void>();
		once = vi.fn<(eventName: string, handler: () => void) => void>((eventName, handler) => {
			this.onceHandlers.set(eventName, handler);
		});
		webContents = {
			on: vi.fn<(event: string, handler: (event: { preventDefault: () => void }) => void) => void>(),
			getURL: vi.fn<() => string>(() => 'app://renderer/index.html'),
			setWindowOpenHandler: vi.fn<(handler: (details: { url: string }) => { action: string }) => void>()
		};

		constructor(options: Record<string, unknown>) {
			this.options = options;
			instances.push(this);
		}
	}

	return {
		BrowserWindow: vi.fn<typeof MockBrowserWindow>(MockBrowserWindow),
		instances,
		app: {
			isPackaged: false,
			getName: vi.fn<() => string>(() => 'TTSMM-EX'),
			getPath: vi.fn<(name: string) => string>(() => '/app/exe'),
			getVersion: vi.fn<() => string>(() => '1.2.3')
		},
		session: {
			defaultSession: {
				extensions: {
					getAllExtensions: vi.fn<() => { id: string; name: string }[]>(() => []),
					loadExtension: vi.fn<(path: string, options?: unknown) => Promise<{ id: string; name: string }>>(),
					on: vi.fn<(...args: never[]) => void>(),
					removeExtension: vi.fn<(id: string) => Promise<{ id: string; name: string }>>(),
					removeListener: vi.fn<(event: string, listener: (...args: never[]) => void) => void>()
				}
			}
		}
	};
});

const menuMock = vi.hoisted(() => ({
	buildMenu: vi.fn<() => void>(),
	constructors: [] as unknown[]
}));

const externalLinksMock = vi.hoisted(() => ({
	openExternalUrl: vi.fn<(url: string) => void>()
}));

vi.mock('electron', () => electronMock);
vi.mock('electron-log', () => ({
	default: {
		error: vi.fn<(...args: unknown[]) => void>(),
		info: vi.fn<(...args: unknown[]) => void>(),
		processMessage: vi.fn<(message: unknown, options?: unknown) => void>(),
		transports: { file: {} }
	}
}));
vi.mock('../../main/menu', () => ({
	default: class MockMenuBuilder {
		constructor(mainWindow: unknown) {
			menuMock.constructors.push(mainWindow);
		}

		buildMenu() {
			menuMock.buildMenu();
		}
	}
}));
vi.mock('../../main/external-links', () => externalLinksMock);
vi.mock('../../main/util', () => ({
	resolveHtmlPath: vi.fn<(fileName: string) => string>((fileName) => `app://renderer/${fileName}`),
	resolvePreloadPath: vi.fn<() => string>(() => '/dist/preload/preload.js')
}));

describe('main window wiring', () => {
	beforeEach(() => {
		electronMock.instances.length = 0;
		vi.clearAllMocks();
		menuMock.constructors.length = 0;
		delete process.env.START_MINIMIZED;
	});

	it('creates the BrowserWindow with hardened renderer settings and app shell wiring', async () => {
		const { createMainWindow } = await import('../../main/window');
		const onDidFinishLoad = vi.fn<() => void>();

		const mainWindow = await createMainWindow({
			isDevelopment: false,
			onDidFinishLoad
		});

		expect(electronMock.BrowserWindow).toHaveBeenCalledTimes(1);
		expect(mainWindow).toBe(electronMock.instances[0]);
		expect(electronMock.instances[0].options).toEqual(
			expect.objectContaining({
				show: false,
				width: 1280,
				height: 820,
				minWidth: 720,
				minHeight: 600,
				autoHideMenuBar: true,
				webPreferences: {
					contextIsolation: true,
					sandbox: true,
					preload: '/dist/preload/preload.js'
				}
			})
		);
		expect(electronMock.instances[0].loadURL).toHaveBeenCalledWith('app://renderer/index.html');
		expect(menuMock.constructors).toEqual([mainWindow]);
		expect(menuMock.buildMenu).toHaveBeenCalledTimes(1);
		if (process.platform === 'darwin') {
			// oxlint-disable-next-line vitest/no-conditional-expect -- platform-dependent behavior: menu bar stays visible only on macOS.
			expect(electronMock.instances[0].setMenuBarVisibility).not.toHaveBeenCalled();
		} else {
			// oxlint-disable-next-line vitest/no-conditional-expect -- platform-dependent behavior: menu bar stays visible only on macOS.
			expect(electronMock.instances[0].setMenuBarVisibility).toHaveBeenCalledWith(false);
		}

		const readyToShow = electronMock.instances[0].onceHandlers.get('ready-to-show');
		expect(readyToShow).toBeDefined();
		readyToShow?.();
		expect(electronMock.instances[0].show).toHaveBeenCalledTimes(1);
		expect(electronMock.instances[0].focus).toHaveBeenCalledTimes(1);

		const windowOpenHandler = vi.mocked(electronMock.instances[0].webContents.setWindowOpenHandler).mock.calls[0]?.[0];
		expect(windowOpenHandler?.({ url: 'https://example.com' })).toEqual({
			action: 'deny'
		});
		expect(externalLinksMock.openExternalUrl).toHaveBeenCalledWith('https://example.com');
		const navigateHandler = vi
			.mocked(electronMock.instances[0].webContents.on)
			.mock.calls.find(([event]) => event === 'will-navigate')?.[1];
		const preventDefault = vi.fn<() => void>();
		expect(navigateHandler).toBeDefined();
		navigateHandler?.({ preventDefault });
		expect(preventDefault).toHaveBeenCalledOnce();
	});
});
