import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { ValidGreenworksChannels } from '../../main/steamworks/types';

const mockSteamworks = {
	on: vi.fn<(channel: ValidGreenworksChannels, callback: (steamID: string | { getRawSteamID: () => string }) => void) => void>(),
	requestUserInformation: vi.fn<(steamID: string, nameOnly: boolean) => boolean>(),
	getFriendPersonaName: vi.fn<(steamID: string) => string>()
};

vi.mock('../../main/steamworks', () => ({
	default: mockSteamworks
}));

describe('steam persona resolution', () => {
	let personaStateChangeListener: ((steamID: string | { getRawSteamID: () => string }) => void) | undefined;

	beforeEach(() => {
		vi.resetModules();
		vi.clearAllMocks();
		personaStateChangeListener = undefined;
		mockSteamworks.on.mockImplementation((channel, callback) => {
			if (channel === ValidGreenworksChannels.PERSONA_STATE_CHANGE) {
				personaStateChangeListener = callback;
			}
		});
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('shares an in-flight Steam persona lookup across main runtime calls', async () => {
		mockSteamworks.requestUserInformation.mockReturnValue(true);
		mockSteamworks.getFriendPersonaName.mockReturnValueOnce('').mockReturnValueOnce('').mockReturnValue('Player One');

		const [{ runMain }, { SteamPersonaCache }] = await Promise.all([
			import('../../main/runtime'),
			import('../../main/steam-persona-cache')
		]);
		const lookup = SteamPersonaCache.use((cache) => cache.resolve('123'));
		const firstLookup = runMain(lookup);
		const secondLookup = runMain(lookup);

		await vi.waitFor(() => {
			expect(mockSteamworks.requestUserInformation).toHaveBeenCalledTimes(1);
			expect(mockSteamworks.on).toHaveBeenCalledTimes(1);
			expect(personaStateChangeListener).toBeDefined();
		});

		// greenworks emits a SteamID object with the persona-state-change event.
		personaStateChangeListener?.({ getRawSteamID: () => '123' });

		await expect(firstLookup).resolves.toBe('Player One');
		await expect(secondLookup).resolves.toBe('Player One');
	});

	it('returns undefined after the timeout and caches names that arrive late', async () => {
		vi.useFakeTimers();
		mockSteamworks.requestUserInformation.mockReturnValue(true);
		mockSteamworks.getFriendPersonaName.mockReturnValue('');

		const [{ ManagedRuntime }, { SteamPersonaCache, SteamPersonaCacheLive }] = await Promise.all([
			import('effect'),
			import('../../main/steam-persona-cache')
		]);
		const runtime = ManagedRuntime.make(SteamPersonaCacheLive);

		const lookup = runtime.runPromise(SteamPersonaCache['use']((cache) => cache.resolve('456')));
		await vi.waitFor(() => {
			expect(mockSteamworks.requestUserInformation).toHaveBeenCalledTimes(1);
		});
		vi.advanceTimersByTime(60_000);

		await expect(lookup).resolves.toBeUndefined();

		mockSteamworks.getFriendPersonaName.mockReturnValue('Late Player');
		personaStateChangeListener?.('456');
		await vi.advanceTimersByTimeAsync(0);

		await expect(runtime.runPromise(SteamPersonaCache['use']((cache) => cache.resolve('456')))).resolves.toBe('Late Player');
		expect(mockSteamworks.requestUserInformation).toHaveBeenCalledTimes(1);
	});

	it('keeps a resolved persona name for later lookups instead of requesting it again', async () => {
		vi.useFakeTimers();
		mockSteamworks.requestUserInformation.mockReturnValue(true);
		mockSteamworks.getFriendPersonaName.mockReturnValue('');
		const [{ ManagedRuntime }, { SteamPersonaCache, SteamPersonaCacheLive }] = await Promise.all([
			import('effect'),
			import('../../main/steam-persona-cache')
		]);
		const runtime = ManagedRuntime.make(SteamPersonaCacheLive);
		const first = runtime.runPromise(SteamPersonaCache['use']((cache) => cache.resolve('123', 1000)));
		await vi.waitFor(() => expect(mockSteamworks.requestUserInformation).toHaveBeenCalledTimes(1));
		mockSteamworks.getFriendPersonaName.mockReturnValue('First name');
		personaStateChangeListener?.('123');
		await expect(first).resolves.toBe('First name');

		// The first lookup's 1s timeout fork is still pending; firing it must
		// not evict or overwrite the resolved name.
		await vi.advanceTimersByTimeAsync(1000);
		mockSteamworks.getFriendPersonaName.mockReturnValue('');
		await expect(runtime.runPromise(SteamPersonaCache['use']((cache) => cache.resolve('123', 5000)))).resolves.toBe('First name');
		expect(mockSteamworks.requestUserInformation).toHaveBeenCalledTimes(1);
	});
});
