import { screen, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { ModType, type AppState } from '../../model';
import { DEFAULT_CONFIG } from '../../renderer/Constants';

type ModLoadingModule = typeof import('../../renderer/components/loading/ModLoading');
type ModelModule = typeof import('../../model');
type TestUtilsModule = typeof import('./test-utils');

// Fresh module graph per test so the mod-metadata cache (a module-level ref
// inside the component's graph) starts empty without a test-only setter.
let ModLoadingComponent!: ModLoadingModule['default'];
let SessionMods!: ModelModule['SessionMods'];
let createAppState!: TestUtilsModule['createAppState'];
let renderWithTestProviders!: TestUtilsModule['renderWithTestProviders'];

function renderModLoading(appState: ReturnType<typeof createAppState>, modLoadCompleteCallback: () => void) {
	return renderWithTestProviders(<ModLoadingComponent appState={appState} modLoadCompleteCallback={modLoadCompleteCallback} />);
}

describe('ModLoading', () => {
	beforeEach(async () => {
		vi.resetModules();
		const [componentModule, modelModule, testUtilsModule] = await Promise.all([
			import('../../renderer/components/loading/ModLoading'),
			import('../../model'),
			import('./test-utils')
		]);
		ModLoadingComponent = componentModule.default;
		SessionMods = modelModule.SessionMods;
		createAppState = testUtilsModule.createAppState;
		renderWithTestProviders = testUtilsModule.renderWithTestProviders;
	});

	it('keeps the route in loading state and surfaces the scan error when metadata loading fails', async () => {
		const appState = createAppState({
			loadingMods: true,
			mods: new SessionMods('', [])
		});
		const modLoadCompleteCallback = vi.fn<() => void>();

		vi.mocked(window.electron.readModMetadata).mockRejectedValueOnce(new Error('scan failed'));

		renderModLoading(appState, modLoadCompleteCallback);

		await waitFor(() => {
			expect(window.electron.readModMetadata).toHaveBeenCalled();
		});
		expect(await screen.findByText('scan failed')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Retry Mod Scan' })).toBeInTheDocument();
		expect(modLoadCompleteCallback).not.toHaveBeenCalled();
		expect(appState.loadingMods).toBe(true);
	});

	it('ignores stale metadata results after a newer scan starts', async () => {
		let resolveFirstScan!: (mods: SessionMods) => void;
		let resolveSecondScan!: (mods: SessionMods) => void;
		const firstScan = new Promise<SessionMods>((resolve) => {
			resolveFirstScan = resolve;
		});
		const secondScan = new Promise<SessionMods>((resolve) => {
			resolveSecondScan = resolve;
		});
		vi.mocked(window.electron.readModMetadata)
			.mockImplementationOnce(() => firstScan)
			.mockImplementationOnce(() => secondScan);

		const sharedState = createAppState({
			loadingMods: true,
			mods: new SessionMods('', [])
		});
		const updateState = vi.fn<(props: Partial<AppState>) => void>((props: Partial<AppState>) => {
			Object.assign(sharedState, props);
		});
		const appStateA = { ...sharedState, updateState };
		const appStateB = { ...sharedState, updateState, forceReloadMods: true };
		const modLoadCompleteCallback = vi.fn<() => void>();
		const freshMods = new SessionMods('', [{ uid: 'local:fresh', id: 'Fresh', name: 'Fresh', type: ModType.LOCAL }]);
		const staleMods = new SessionMods('', [{ uid: 'local:stale', id: 'Stale', name: 'Stale', type: ModType.LOCAL }]);

		const { rerender } = renderWithTestProviders(
			<ModLoadingComponent appState={appStateA} modLoadCompleteCallback={modLoadCompleteCallback} />
		);
		rerender(<ModLoadingComponent appState={appStateB} modLoadCompleteCallback={modLoadCompleteCallback} />);

		resolveSecondScan(freshMods);
		await waitFor(() => {
			expect(modLoadCompleteCallback).toHaveBeenCalledTimes(1);
			expect(sharedState.mods).toBe(freshMods);
		});

		resolveFirstScan(staleMods);
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(sharedState.mods).toBe(freshMods);
		expect(modLoadCompleteCallback).toHaveBeenCalledTimes(1);
	});

	it('does not restart the metadata scan when equivalent state objects are rerendered', async () => {
		const activeCollection = { name: 'default', mods: ['local:kept'] };
		const refreshedMods = new SessionMods('', [{ uid: 'local:fresh', id: 'Fresh', name: 'Fresh', type: ModType.LOCAL }]);
		let resolveMetadata!: (mods: SessionMods) => void;
		vi.mocked(window.electron.readModMetadata).mockReturnValue(
			new Promise((resolve) => {
				resolveMetadata = resolve;
			})
		);
		const appState = createAppState({
			activeCollection,
			allCollectionNames: new Set(['default']),
			allCollections: new Map([['default', activeCollection]]),
			loadingMods: true,
			mods: new SessionMods('', [])
		});
		const modLoadCompleteCallback = vi.fn<() => void>();
		const { rerender } = renderWithTestProviders(
			<ModLoadingComponent appState={appState} modLoadCompleteCallback={modLoadCompleteCallback} />
		);

		await waitFor(() => {
			expect(window.electron.readModMetadata).toHaveBeenCalledTimes(1);
		});

		const equivalentCollection = { name: 'default', mods: ['local:kept'] };
		const equivalentState = {
			...appState,
			allCollections: new Map([['default', equivalentCollection]]),
			config: { ...appState.config, userOverrides: new Map(appState.config.userOverrides) }
		};

		rerender(<ModLoadingComponent appState={equivalentState} modLoadCompleteCallback={modLoadCompleteCallback} />);
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(window.electron.readModMetadata).toHaveBeenCalledTimes(1);
		expect(modLoadCompleteCallback).not.toHaveBeenCalled();

		resolveMetadata(refreshedMods);
		await waitFor(() => {
			expect(modLoadCompleteCallback).toHaveBeenCalledTimes(1);
		});
		expect(modLoadCompleteCallback).toHaveBeenCalledTimes(1);
	});

	it('does not restart after a force refresh commits and rerenders before unmounting', async () => {
		const activeCollection = { name: 'default', mods: ['local:kept'] };
		const refreshedMods = new SessionMods('', [{ uid: 'local:fresh', id: 'Fresh', name: 'Fresh', type: ModType.LOCAL }]);
		vi.mocked(window.electron.readModMetadata).mockResolvedValue(refreshedMods);
		const sharedState = createAppState({
			activeCollection,
			allCollectionNames: new Set(['default']),
			allCollections: new Map([['default', activeCollection]]),
			forceReloadMods: true,
			loadingMods: true,
			mods: new SessionMods('', [])
		});
		const updateState = vi.fn<(props: Partial<AppState>) => void>((props: Partial<AppState>) => {
			Object.assign(sharedState, props);
		});
		const modLoadCompleteCallback = vi.fn<() => void>();
		const { rerender } = renderWithTestProviders(
			<ModLoadingComponent appState={{ ...sharedState, updateState }} modLoadCompleteCallback={modLoadCompleteCallback} />
		);

		await waitFor(() => {
			expect(modLoadCompleteCallback).toHaveBeenCalledTimes(1);
		});
		expect(sharedState.loadingMods).toBe(false);
		expect(sharedState.forceReloadMods).toBe(false);
		expect(window.electron.readModMetadata).toHaveBeenCalledTimes(1);

		const equivalentCollection = { name: 'default', mods: ['local:kept'] };
		const nextUpdateState = vi.fn<(props: Partial<AppState>) => void>((props: Partial<AppState>) => {
			Object.assign(sharedState, props);
		});
		rerender(
			<ModLoadingComponent
				appState={{
					...sharedState,
					allCollections: new Map([['default', equivalentCollection]]),
					config: {
						...sharedState.config,
						userOverrides: new Map(sharedState.config.userOverrides)
					},
					updateState: nextUpdateState
				}}
				modLoadCompleteCallback={modLoadCompleteCallback}
			/>
		);
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(window.electron.readModMetadata).toHaveBeenCalledTimes(1);
		expect(modLoadCompleteCallback).toHaveBeenCalledTimes(1);
		expect(nextUpdateState).not.toHaveBeenCalled();
	});

	it('does not read metadata again when the loader remounts with the same scan inputs', async () => {
		const activeCollection = { name: 'default', mods: ['local:kept'] };
		const refreshedMods = new SessionMods('', [{ uid: 'local:fresh', id: 'Fresh', name: 'Fresh', type: ModType.LOCAL }]);
		vi.mocked(window.electron.readModMetadata).mockResolvedValue(refreshedMods);
		const sharedState = createAppState({
			activeCollection,
			allCollectionNames: new Set(['default']),
			allCollections: new Map([['default', activeCollection]]),
			loadingMods: true,
			mods: new SessionMods('', [])
		});
		const modLoadCompleteCallback = vi.fn<() => void>();
		const firstRender = renderWithTestProviders(
			<ModLoadingComponent appState={sharedState} modLoadCompleteCallback={modLoadCompleteCallback} />
		);

		await waitFor(() => {
			expect(modLoadCompleteCallback).toHaveBeenCalledTimes(1);
		});
		expect(window.electron.readModMetadata).toHaveBeenCalledTimes(1);

		firstRender.unmount();
		renderWithTestProviders(
			<ModLoadingComponent appState={{ ...sharedState, loadingMods: true }} modLoadCompleteCallback={modLoadCompleteCallback} />
		);

		await waitFor(() => {
			expect(modLoadCompleteCallback).toHaveBeenCalledTimes(2);
		});
		expect(window.electron.readModMetadata).toHaveBeenCalledTimes(1);
	});

	it('reads metadata again when a force reload remounts with the same scan inputs', async () => {
		const activeCollection = { name: 'default', mods: ['local:kept'] };
		const refreshedMods = new SessionMods('', [{ uid: 'local:fresh', id: 'Fresh', name: 'Fresh', type: ModType.LOCAL }]);
		const reloadedMods = new SessionMods('', [{ uid: 'local:reloaded', id: 'Reloaded', name: 'Reloaded', type: ModType.LOCAL }]);
		vi.mocked(window.electron.readModMetadata).mockResolvedValueOnce(refreshedMods).mockResolvedValueOnce(reloadedMods);
		const sharedState = createAppState({
			activeCollection,
			allCollectionNames: new Set(['default']),
			allCollections: new Map([['default', activeCollection]]),
			forceReloadMods: true,
			loadingMods: true,
			mods: new SessionMods('', [])
		});
		const modLoadCompleteCallback = vi.fn<() => void>();
		const firstRender = renderWithTestProviders(
			<ModLoadingComponent appState={sharedState} modLoadCompleteCallback={modLoadCompleteCallback} />
		);

		await waitFor(() => {
			expect(modLoadCompleteCallback).toHaveBeenCalledTimes(1);
		});
		expect(window.electron.readModMetadata).toHaveBeenCalledTimes(1);

		firstRender.unmount();
		renderWithTestProviders(
			<ModLoadingComponent
				appState={{ ...sharedState, forceReloadMods: true, loadingMods: true }}
				modLoadCompleteCallback={modLoadCompleteCallback}
			/>
		);

		await waitFor(() => {
			expect(modLoadCompleteCallback).toHaveBeenCalledTimes(2);
		});
		expect(window.electron.readModMetadata).toHaveBeenCalledTimes(2);
		// The forced remount's distinct scan result is the one committed.
		expect(sharedState.mods).toBe(reloadedMods);
	});

	it('refreshes mod metadata without changing the active collection', async () => {
		const activeCollection = { name: 'default', mods: ['local:kept'] };
		const refreshedMods = new SessionMods('', [{ uid: 'local:fresh', id: 'Fresh', name: 'Fresh', type: ModType.LOCAL }]);
		vi.mocked(window.electron.readModMetadata).mockResolvedValueOnce(refreshedMods);
		const appState = createAppState({
			activeCollection,
			allCollectionNames: new Set(['default']),
			allCollections: new Map([['default', activeCollection]]),
			forceReloadMods: true,
			loadingMods: true,
			mods: new SessionMods('', [])
		});
		const modLoadCompleteCallback = vi.fn<() => void>();

		renderModLoading(appState, modLoadCompleteCallback);

		await waitFor(() => {
			expect(modLoadCompleteCallback).toHaveBeenCalledTimes(1);
		});

		expect(window.electron.readModMetadata).toHaveBeenCalledWith(undefined, [`workshop:${DEFAULT_CONFIG.workshopID}`], {
			treatNuterraSteamBetaAsEquivalent: true
		});
		expect(appState.activeCollection).toBe(activeCollection);
		expect(appState.mods).toBe(refreshedMods);
		expect(appState.loadingMods).toBe(false);
		expect(appState.forceReloadMods).toBe(false);
	});
});
