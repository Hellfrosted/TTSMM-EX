import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createTestWrapper } from './test-utils';

type GameStatusCacheModule = typeof import('../../renderer/game-status-cache');
type UseGameRunningModule = typeof import('../../renderer/hooks/collections/useGameRunning');

// Fresh module graph per test: the game-status cache ref starts empty without
// a test-only setter on the prod module.
let readGameRunningCache!: GameStatusCacheModule['readGameRunningCache'];
let useGameRunning!: UseGameRunningModule['useGameRunning'];

describe('useGameRunning', () => {
	beforeEach(async () => {
		vi.clearAllMocks();
		vi.resetModules();
		const [gameStatusModule, hookModule] = await Promise.all([
			import('../../renderer/game-status-cache'),
			import('../../renderer/hooks/collections/useGameRunning')
		]);
		readGameRunningCache = gameStatusModule.readGameRunningCache;
		useGameRunning = hookModule.useGameRunning;
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('continues polling after an initial false result', async () => {
		vi.mocked(window.electron.isGameRunning).mockResolvedValueOnce(false).mockResolvedValueOnce(false);

		renderHook(() => useGameRunning(), { wrapper: createTestWrapper() });

		await act(async () => {
			await Promise.resolve();
		});
		expect(window.electron.isGameRunning).toHaveBeenCalledTimes(1);

		await act(async () => {
			await vi.advanceTimersByTimeAsync(5000);
		});

		expect(window.electron.isGameRunning).toHaveBeenCalledTimes(2);
	});

	it('starts polling when effects are remounted in StrictMode', async () => {
		vi.mocked(window.electron.isGameRunning).mockResolvedValue(true);
		const { result } = renderHook(() => useGameRunning(), { wrapper: StrictMode });
		await act(async () => {
			await Promise.resolve();
		});
		expect(window.electron.isGameRunning).toHaveBeenCalledOnce();
		expect(result.current.effectiveGameRunning).toBe(true);
	});

	it('ignores stale poll results when a newer request resolves first', async () => {
		const resolvers: Array<(value: boolean) => void> = [];
		vi.mocked(window.electron.isGameRunning).mockImplementation(
			() =>
				new Promise<boolean>((resolve) => {
					resolvers.push(resolve);
				})
		);

		const { result } = renderHook(() => useGameRunning(), { wrapper: createTestWrapper() });

		await act(async () => {
			await Promise.resolve();
		});
		expect(window.electron.isGameRunning).toHaveBeenCalledTimes(1);

		await act(async () => {
			result.current.beginLaunch();
			await Promise.resolve();
		});

		expect(window.electron.isGameRunning).toHaveBeenCalledTimes(2);

		await act(async () => {
			resolvers[1]?.(true);
			await Promise.resolve();
		});

		expect(result.current.effectiveGameRunning).toBe(true);

		await act(async () => {
			resolvers[0]?.(false);
			await Promise.resolve();
		});

		expect(result.current.effectiveGameRunning).toBe(true);
		await expect(readGameRunningCache()).resolves.toBe(true);
	});
});
