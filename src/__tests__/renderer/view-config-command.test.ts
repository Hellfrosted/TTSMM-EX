import { describe, expect, it, vi } from 'vite-plus/test';
import { DEFAULT_CONFIG } from '../../renderer/Constants';
import { persistViewConfigChange } from '../../renderer/view-config-command';

describe('view-config-command', () => {
	it('persists view config changes and commits the saved config to app state', async () => {
		const nextConfig = {
			...DEFAULT_CONFIG,
			currentPath: '/block-lookup',
			viewConfigs: {},
			ignoredValidationErrors: new Map(),
			userOverrides: new Map()
		};
		const savedConfig = { ...nextConfig, currentPath: '/saved-by-main' };
		const updateState = vi.fn<Parameters<typeof persistViewConfigChange>[0]['updateState']>();
		const openNotification = vi.fn<Parameters<typeof persistViewConfigChange>[0]['openNotification']>();
		const logger = {
			error: vi.fn<Parameters<typeof persistViewConfigChange>[0]['logger']['error']>()
		};
		vi.mocked(window.electron.updateConfig).mockResolvedValueOnce(savedConfig);

		await persistViewConfigChange({
			logger,
			nextConfig,
			openNotification,
			updateState
		});

		expect(window.electron.updateConfig).toHaveBeenCalledWith(nextConfig);
		expect(updateState).toHaveBeenCalledWith({ config: savedConfig });
	});

	it('logs and reports rejected view config writes without committing app state', async () => {
		const nextConfig = {
			...DEFAULT_CONFIG,
			currentPath: '/block-lookup',
			viewConfigs: {},
			ignoredValidationErrors: new Map(),
			userOverrides: new Map()
		};
		const updateState = vi.fn<Parameters<typeof persistViewConfigChange>[0]['updateState']>();
		const openNotification = vi.fn<Parameters<typeof persistViewConfigChange>[0]['openNotification']>();
		const logger = {
			error: vi.fn<Parameters<typeof persistViewConfigChange>[0]['logger']['error']>()
		};
		vi.mocked(window.electron.updateConfig).mockResolvedValueOnce(null);

		await expect(
			persistViewConfigChange({
				logger,
				nextConfig,
				openNotification,
				updateState
			})
		).resolves.toBe(false);

		expect(updateState).not.toHaveBeenCalled();
		expect(logger.error).toHaveBeenCalledWith(expect.any(Error));
		expect(openNotification).toHaveBeenCalledWith(
			{
				message: 'Failed to update view settings',
				placement: 'bottomLeft',
				duration: null
			},
			'error'
		);
	});
});
