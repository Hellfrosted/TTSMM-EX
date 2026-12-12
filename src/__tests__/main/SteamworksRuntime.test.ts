import { Effect } from 'effect';
import { describe, expect, it, vi } from 'vite-plus/test';
import { EResult, UGCItemState } from '../../main/steamworks/types';
import { classifySteamworksReadiness, SteamworksRuntime } from '../../main/steamworks-runtime';
import { refreshWorkshopMetadata, runSteamworksAction } from '../../main/workshop-actions';
import { ModType } from '../../model';

describe('SteamworksRuntime', () => {
	it('reports native initialization errors when Steamworks cannot load', () => {
		const logger = {
			warn: vi.fn<(...args: unknown[]) => void>(),
			error: vi.fn<(...args: unknown[]) => void>()
		};
		const steamworks = {
			init: vi.fn<() => boolean>(() => {
				throw new Error('greenworks unavailable');
			})
		};
		const runtime = new SteamworksRuntime({
			steamworks: steamworks,
			logger: logger
		});

		expect(runtime.tryInit()).toEqual({
			inited: false,
			error: 'Error: greenworks unavailable',
			readiness: { kind: 'native-module-unavailable', retryable: true }
		});
	});

	it('does not re-initialize Steamworks after a successful init', () => {
		const init = vi.fn<() => boolean>(() => true);
		const runtime = new SteamworksRuntime({ steamworks: { init } });

		expect(runtime.tryInit()).toEqual({ inited: true, error: undefined, readiness: { kind: 'ready', retryable: false } });
		expect(runtime.tryInit()).toEqual({ inited: true, error: undefined, readiness: { kind: 'ready', retryable: false } });
		expect(init).toHaveBeenCalledTimes(1);
	});

	it('reports a false init result instead of clearing the error state', () => {
		const init = vi.fn<() => boolean>().mockReturnValueOnce(false).mockReturnValueOnce(true);
		const runtime = new SteamworksRuntime({ steamworks: { init } });

		expect(runtime.tryInit()).toEqual({
			inited: false,
			error: 'Steamworks init returned false',
			readiness: { kind: 'native-module-unavailable', retryable: true }
		});
		expect(runtime.tryInit()).toEqual({ inited: true, error: undefined, readiness: { kind: 'ready', retryable: false } });
		expect(init).toHaveBeenCalledTimes(2);
	});

	it('classifies stable readiness outcomes from native initialization results', () => {
		expect(classifySteamworksReadiness(true)).toEqual({ kind: 'ready', retryable: false });
		expect(classifySteamworksReadiness(false, 'Error: greenworks unavailable')).toEqual({
			kind: 'native-module-unavailable',
			retryable: true
		});
		expect(classifySteamworksReadiness(false, 'Error: Steam is not running')).toEqual({
			kind: 'steam-not-running',
			retryable: true
		});
		expect(classifySteamworksReadiness(false, "Maybe that's not really YOUR app ID? 285920")).toEqual({
			kind: 'wrong-app-id',
			retryable: false
		});
		expect(classifySteamworksReadiness(false, 'Error: unexpected native failure')).toEqual({
			kind: 'unknown-failure',
			retryable: true
		});
	});

	it('keeps readiness gating and native result handling behind the runtime action runner', async () => {
		const logger = {
			error: vi.fn<(...args: unknown[]) => void>()
		};
		const action = vi.fn<(success: (result: EResult) => void) => void>((success) => {
			success(EResult.k_EResultFail);
		});

		await expect(
			Effect.runPromise(
				runSteamworksAction({ inited: false, readiness: { kind: 'steam-not-running', retryable: true } }, 'Failed action', action, logger)
			)
		).resolves.toBe(false);
		expect(action).not.toHaveBeenCalled();

		await expect(
			Effect.runPromise(
				runSteamworksAction({ inited: true, readiness: { kind: 'ready', retryable: false } }, 'Failed action', action, logger)
			)
		).resolves.toBe(false);
		expect(action).toHaveBeenCalledTimes(1);
	});

	it('clears stale workshop state flags when Steam reports no flags', async () => {
		const update = await Effect.runPromise(
			refreshWorkshopMetadata(
				{
					uid: 'workshop:42',
					type: ModType.WORKSHOP,
					workshopID: 42n,
					subscribed: true,
					installed: true,
					downloadPending: true,
					downloading: true,
					needsUpdate: true
				},
				{
					loadModDetailsFromPath: () => Effect.succeed(null),
					steamworks: {
						ugcGetItemState: () => UGCItemState.None,
						ugcGetItemInstallInfo: () => undefined
					}
				}
			)
		);
		expect(update).toEqual(
			expect.objectContaining({
				subscribed: false,
				installed: false,
				downloadPending: false,
				downloading: false,
				needsUpdate: false
			})
		);
	});
});
