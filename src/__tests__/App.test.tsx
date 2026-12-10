import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type AppModule = typeof import('../renderer/App');
type AppRoutesModule = typeof import('../renderer/routes');
type AppStateModule = typeof import('../renderer/state/app-state');
type ConstantsModule = typeof import('../renderer/Constants');
type ConfigCacheModule = typeof import('../renderer/config-cache');
type ModMetadataCacheModule = typeof import('../renderer/mod-metadata-cache');

// Fresh module graph per test (see beforeEach): every App-surface binding used
// below comes from the same dynamically imported graph so the app-state store
// and React copy match the rendered App.
let App!: AppModule['default'];
let AppShell!: AppModule['AppShell'];
let AppViewStage!: AppModule['AppViewStage'];
let AppRoutes!: AppRoutesModule['AppRoutes'];
let AppStateProvider!: AppStateModule['AppStateProvider'];
let useAppStateSelector!: AppStateModule['useAppStateSelector'];
let DEFAULT_CONFIG!: ConstantsModule['DEFAULT_CONFIG'];
let setConfigCacheData!: ConfigCacheModule['setConfigCacheData'];
let setModMetadataCacheData!: ModMetadataCacheModule['setModMetadataCacheData'];

const STARTUP_ROUTE_TIMEOUT_MS = 25000;
const STARTUP_ROUTE_TEST_TIMEOUT_MS = 30000;

function AppFlowProbe() {
	const location = useLocation();
	const loadingMods = useAppStateSelector((state) => state.loadingMods);
	const forceReloadMods = useAppStateSelector((state) => state.forceReloadMods);

	return (
		<div>
			<div data-testid="location">{location.pathname}</div>
			<div data-testid="loading-mods">{String(loadingMods)}</div>
			<div data-testid="force-reload-mods">{String(forceReloadMods)}</div>
		</div>
	);
}

function InitializedConfigSeeder() {
	const updateState = useAppStateSelector((state) => state.updateState);

	React.useLayoutEffect(() => {
		updateState({ initializedConfigs: true });
	}, [updateState]);

	return null;
}

function AppShellInitializedHarness() {
	const location = useLocation();
	const navigate = useNavigate();

	return (
		<AppStateProvider navigate={(path) => void navigate(path)}>
			<InitializedConfigSeeder />
			<AppShell />
			<div data-testid="location">{location.pathname}</div>
		</AppStateProvider>
	);
}

async function expectStartupCollectionWorkspaceReady() {
	await waitFor(
		() => {
			expect(window.electron.steamworksInited).toHaveBeenCalledTimes(1);
			expect(window.electron.resolveStartupCollection).toHaveBeenCalledTimes(1);
			expect(window.electron.readModMetadata).toHaveBeenCalledTimes(1);
		},
		{ timeout: STARTUP_ROUTE_TIMEOUT_MS }
	);
	await new Promise((resolve) => setTimeout(resolve, 750));

	expect(window.electron.steamworksInited).toHaveBeenCalledTimes(1);
	expect(window.electron.resolveStartupCollection).toHaveBeenCalledTimes(1);
	expect(window.electron.readModMetadata).toHaveBeenCalledTimes(1);
	expect(screen.queryByText('Verifying Steamworks access')).not.toBeInTheDocument();
	expect(screen.queryByText('Preparing TTSMM-EX')).not.toBeInTheDocument();
	expect(document.querySelector('[data-view-stage="collections"]')).toHaveClass('is-active');
	expect(document.querySelector('.CollectionViewLayout')).toBeInTheDocument();
}

beforeEach(async () => {
	vi.resetModules();
	const [appModule, routesModule, appStateModule, constantsModule, configCacheModule, modMetadataCacheModule] = await Promise.all([
		import('../renderer/App'),
		import('../renderer/routes'),
		import('../renderer/state/app-state'),
		import('../renderer/Constants'),
		import('../renderer/config-cache'),
		import('../renderer/mod-metadata-cache')
	]);

	App = appModule.default;
	AppShell = appModule.AppShell;
	AppViewStage = appModule.AppViewStage;
	AppRoutes = routesModule.AppRoutes;
	AppStateProvider = appStateModule.AppStateProvider;
	useAppStateSelector = appStateModule.useAppStateSelector;
	DEFAULT_CONFIG = constantsModule.DEFAULT_CONFIG;
	setConfigCacheData = configCacheModule.setConfigCacheData;
	setModMetadataCacheData = modMetadataCacheModule.setModMetadataCacheData;
});

afterEach(() => {
	cleanup();
	setConfigCacheData(undefined);
	setModMetadataCacheData(new Map());
});

describe('App', () => {
	it('moves focus out of an inactive view stage before hiding it from assistive tech', async () => {
		const { rerender } = render(
			<AppViewStage active={true} name="collections">
				<button type="button">Focused row</button>
			</AppViewStage>
		);
		const focusedRow = screen.getByRole('button', { name: 'Focused row' });
		focusedRow.focus();
		expect(focusedRow).toHaveFocus();

		rerender(
			<AppViewStage active={false} name="collections">
				<button type="button">Focused row</button>
			</AppViewStage>
		);

		await waitFor(() => {
			expect(focusedRow).not.toHaveFocus();
			expect(focusedRow.closest('[data-view-stage="collections"]')).toHaveAttribute('aria-hidden', 'true');
		});
	});

	it('registers app-level refresh handlers and flips loading state on mod refresh', async () => {
		let modRefreshHandler: (() => void) | undefined;

		vi.mocked(window.electron.onModRefreshRequested).mockImplementation((callback) => {
			modRefreshHandler = callback;
			return vi.fn();
		});
		vi.mocked(window.electron.onReloadSteamworks).mockImplementation(() => {
			return vi.fn();
		});

		render(
			<MemoryRouter initialEntries={['/collections/main']}>
				<Routes>
					<Route path="/" element={<App />}>
						<Route path="*" element={<AppFlowProbe />} />
					</Route>
				</Routes>
			</MemoryRouter>
		);

		await waitFor(() => {
			expect(window.electron.onModRefreshRequested).toHaveBeenCalledTimes(1);
			expect(window.electron.onReloadSteamworks).toHaveBeenCalledTimes(1);
			expect(screen.getAllByTestId('location').some((element) => element.textContent === '/loading/steamworks')).toBe(true);
		});

		act(() => {
			modRefreshHandler?.();
		});

		await waitFor(() => {
			expect(screen.getAllByTestId('loading-mods').at(-1)).toHaveTextContent('true');
			expect(screen.getByTestId('force-reload-mods')).toHaveTextContent('true');
		});
	});

	it('does not force Steamworks verification again when the shell remounts after config startup initialized', async () => {
		render(
			<MemoryRouter initialEntries={['/collections/main']}>
				<Routes>
					<Route path="*" element={<AppShellInitializedHarness />} />
				</Routes>
			</MemoryRouter>
		);

		await waitFor(() => {
			expect(window.electron.onModRefreshRequested).toHaveBeenCalledTimes(1);
		});
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(screen.getByTestId('location')).toHaveTextContent('/collections/main');
		expect(document.querySelector('[data-view-stage="collections"]')).toHaveClass('is-active');
	});

	it('mounts the target workspace stage during navigation preview before the route commits', async () => {
		render(
			<MemoryRouter initialEntries={['/settings']}>
				<Routes>
					<Route path="*" element={<AppShellInitializedHarness />} />
				</Routes>
			</MemoryRouter>
		);

		const collectionsButton = await screen.findByTitle('Mod Collections', undefined, { timeout: 5000 });

		expect(screen.getByTestId('location')).toHaveTextContent('/settings');
		expect(document.querySelector('[data-view-stage="collections"]')).not.toBeInTheDocument();

		fireEvent.click(collectionsButton);

		const collectionsStage = document.querySelector('[data-view-stage="collections"]');
		expect(screen.getByTestId('location')).toHaveTextContent('/settings');
		expect(collectionsStage).toBeInTheDocument();
		expect(collectionsStage).toHaveAttribute('data-active', 'true');
	});

	it(
		'runs the startup loading routes once before entering the collection workspace',
		async () => {
			render(
				<MemoryRouter initialEntries={['/collections/main']}>
					<AppRoutes />
				</MemoryRouter>
			);

			await expectStartupCollectionWorkspaceReady();
		},
		STARTUP_ROUTE_TEST_TIMEOUT_MS
	);

	it(
		'does not loop when the saved startup route points at a loading screen',
		async () => {
			vi.mocked(window.electron.readConfig).mockResolvedValueOnce({
				...DEFAULT_CONFIG,
				viewConfigs: {},
				ignoredValidationErrors: new Map(),
				userOverrides: new Map(),
				currentPath: '/loading/steamworks'
			});

			render(
				<MemoryRouter initialEntries={['/collections/main']}>
					<AppRoutes />
				</MemoryRouter>
			);

			await expectStartupCollectionWorkspaceReady();
		},
		STARTUP_ROUTE_TEST_TIMEOUT_MS
	);
});
