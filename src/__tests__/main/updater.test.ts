// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

const noopUpdateCheckReject = (_error: Error): void => {};

const autoUpdaterMock = vi.hoisted(() => ({
	autoDownload: true,
	checkForUpdates: vi.fn<() => Promise<undefined>>(),
	downloadUpdate: vi.fn<() => Promise<unknown>>(),
	logger: null,
	on: vi.fn<(event: string, handler: (...args: never[]) => void) => void>(),
	quitAndInstall: vi.fn<() => void>()
}));

vi.mock('electron-updater', () => ({
	autoUpdater: autoUpdaterMock
}));

const dialogMock = vi.hoisted(() => ({
	showErrorBox: vi.fn<(title: string, content?: string) => void>(),
	showMessageBox: vi.fn<(options?: unknown) => Promise<{ response: number; checkboxChecked: boolean }>>()
}));

vi.mock('electron', () => ({
	dialog: dialogMock
}));

const logMock = vi.hoisted(() => ({
	error: vi.fn<(...args: unknown[]) => void>()
}));

vi.mock('electron-log', () => ({
	default: logMock
}));

describe('updater', () => {
	beforeEach(() => {
		vi.resetModules();
		autoUpdaterMock.autoDownload = true;
		autoUpdaterMock.checkForUpdates.mockReset();
		autoUpdaterMock.downloadUpdate.mockReset();
		autoUpdaterMock.logger = null;
		autoUpdaterMock.on.mockReset();
		autoUpdaterMock.quitAndInstall.mockReset();
		dialogMock.showErrorBox.mockClear();
		logMock.error.mockClear();
	});

	it('requires confirmation for updates found at startup', async () => {
		autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined);
		const { checkForStartupUpdates } = await import('../../main/updater');

		checkForStartupUpdates();
		await Promise.resolve();

		expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledOnce();
		expect(autoUpdaterMock.on).toHaveBeenCalledWith('update-available', expect.any(Function));
		expect(autoUpdaterMock.autoDownload).toBe(false);
		dialogMock.showMessageBox.mockResolvedValueOnce({
			response: 1,
			checkboxChecked: false
		});
		const handler = autoUpdaterMock.on.mock.calls.find(([event]) => event === 'update-available')?.[1];
		expect(handler).toBeDefined();
		handler?.();
		await vi.waitFor(() => expect(dialogMock.showMessageBox).toHaveBeenCalledOnce());
		expect(autoUpdaterMock.downloadUpdate).not.toHaveBeenCalled();
	});

	it('logs but does not show an error dialog for a failed automatic startup check', async () => {
		autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined);
		const { checkForStartupUpdates } = await import('../../main/updater');

		checkForStartupUpdates();

		const handler = autoUpdaterMock.on.mock.calls.find(([event]) => event === 'error')?.[1];
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- mock captures the error listener with never[] args; this test emits one Error.
		(handler as ((error: Error) => void) | undefined)?.(new Error('offline'));

		expect(dialogMock.showErrorBox).not.toHaveBeenCalled();
		expect(logMock.error).toHaveBeenCalledWith(expect.any(Error));
	});

	it('shows an error dialog for a failed menu-initiated check and resets the menu item', async () => {
		autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined);
		const { checkForMenuUpdates } = await import('../../main/updater');
		const menuItem = { enabled: true };

		// oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment -- stub MenuItem exercising only the enabled toggle; the mocked electron module provides no MenuItem constructor.
		checkForMenuUpdates(menuItem);
		expect(menuItem.enabled).toBe(false);

		const handler = autoUpdaterMock.on.mock.calls.find(([event]) => event === 'error')?.[1];
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- mock captures the error listener with never[] args; this test emits one Error.
		(handler as ((error: Error) => void) | undefined)?.(new Error('offline'));

		expect(dialogMock.showErrorBox).toHaveBeenCalledWith('Error: ', expect.stringContaining('offline'));
		expect(menuItem.enabled).toBe(true);

		// The menu-initiated flag is cleared once the check completes.
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- mock captures the error listener with never[] args; this test emits one Error.
		(handler as ((error: Error) => void) | undefined)?.(new Error('offline again'));
		expect(dialogMock.showErrorBox).toHaveBeenCalledTimes(1);
		expect(logMock.error).toHaveBeenCalledWith(expect.objectContaining({ message: 'offline again' }));
	});

	it('disables and restores the menu item when a manual update check fails', async () => {
		let rejectUpdateCheck: (error: Error) => void = noopUpdateCheckReject;
		const updateCheck = new Promise<never>((_, reject) => {
			rejectUpdateCheck = reject;
		});
		autoUpdaterMock.checkForUpdates.mockReturnValue(updateCheck);
		const { checkForMenuUpdates } = await import('../../main/updater');
		const menuItem = { enabled: true };

		// oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment -- stub MenuItem exercising only the enabled toggle; the mocked electron module provides no MenuItem constructor.
		checkForMenuUpdates(menuItem);
		expect(menuItem.enabled).toBe(false);

		rejectUpdateCheck(new Error('offline'));
		await updateCheck.catch(() => undefined);

		expect(menuItem.enabled).toBe(true);
	});
});
