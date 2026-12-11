import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import type { PropsWithChildren } from 'react';
import {
	lazy,
	memo,
	Suspense,
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useReducer,
	useRef,
	useState
} from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import api from 'renderer/Api';
import { AppStateProvider, type CollectionWorkspaceAppState, useAppStateSelector } from 'renderer/state/app-state';
import { APP_ROUTES } from 'shared/app-route-policy';
import { createAppShellViewModel, getAppRouteKind } from './app-view-model';
import ViewStageLoadingFallback from './components/loading/ViewStageLoadingFallback';
import { NotificationViewport } from './components/NotificationViewport';
import { appCssVariables } from './theme';

const loadCollectionView = () => import('./views/CollectionView');
const loadSettingsView = () => import('./views/SettingsView');
const loadBlockLookupView = () => import('./views/BlockLookupView');
const loadModsBrowserView = () => import('./views/ModsBrowserView');
const loadPopulationPoolView = () => import('./views/PopulationPoolView');
const loadMenuBar = () => import('./components/MenuBar');

const CollectionViewLazy = lazy(async () => {
	const module = await loadCollectionView();
	return { default: module.CollectionView };
});

const SettingsViewLazy = lazy(async () => {
	const module = await loadSettingsView();
	return { default: module.SettingsView };
});

const BlockLookupViewLazy = lazy(async () => {
	const module = await loadBlockLookupView();
	return { default: module.BlockLookupView };
});

const PopulationPoolViewLazy = lazy(async () => {
	const module = await loadPopulationPoolView();
	return { default: module.PopulationPoolView };
});

const ModsBrowserViewLazy = lazy(async () => {
	const module = await loadModsBrowserView();
	return { default: module.ModsBrowserView };
});

const MenuBarLazy = lazy(async () => {
	const module = await loadMenuBar();
	return { default: module.default };
});

let initialSteamworksVerificationRequested = false;

interface AppViewStageProps extends PropsWithChildren {
	active: boolean;
	name: 'loading' | 'collections' | 'population-pool' | 'settings' | 'block-lookup' | 'mods-browser';
	overflow?: 'auto' | 'hidden';
}

export function AppViewStage({ active, children, name, overflow = 'hidden' }: AppViewStageProps) {
	const stageRef = useRef<HTMLDivElement>(null);
	const [containsFocus, setContainsFocus] = useReducer((_current: boolean, next: boolean) => next, false);
	const hideFromAssistiveTech = !active && !containsFocus;

	useLayoutEffect(() => {
		if (active || !containsFocus) {
			return;
		}

		const activeElement = document.activeElement;
		if (activeElement instanceof HTMLElement && stageRef.current?.contains(activeElement)) {
			activeElement.blur();
		}
	}, [active, containsFocus]);

	return (
		<div
			ref={stageRef}
			aria-hidden={hideFromAssistiveTech || undefined}
			className={`AppViewStage${active ? ' is-active' : ''}`}
			data-active={active ? 'true' : 'false'}
			data-view-stage={name}
			onBlurCapture={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget)) {
					setContainsFocus(false);
				}
			}}
			onFocusCapture={() => {
				setContainsFocus(true);
			}}
			style={{
				overflow
			}}
		>
			{children}
		</div>
	);
}

const CollectionsStageView = memo(function CollectionsStageView() {
	const activeCollection = useAppStateSelector((state) => state.activeCollection);
	const allCollectionNames = useAppStateSelector((state) => state.allCollectionNames);
	const allCollections = useAppStateSelector((state) => state.allCollections);
	const config = useAppStateSelector((state) => state.config);
	const forceReloadMods = useAppStateSelector((state) => state.forceReloadMods);
	const launchingGame = useAppStateSelector((state) => state.launchingGame);
	const loadingMods = useAppStateSelector((state) => state.loadingMods);
	const mods = useAppStateSelector((state) => state.mods);
	const updateState = useAppStateSelector((state) => state.updateState);
	const appState = useMemo<CollectionWorkspaceAppState>(
		() => ({
			activeCollection,
			allCollectionNames,
			allCollections,
			config,
			forceReloadMods,
			launchingGame,
			loadingMods,
			mods,
			updateState
		}),
		[activeCollection, allCollectionNames, allCollections, config, forceReloadMods, launchingGame, loadingMods, mods, updateState]
	);
	return <CollectionViewLazy appState={appState} />;
});

const SettingsStageView = memo(function SettingsStageView() {
	const config = useAppStateSelector((state) => state.config);
	const configErrors = useAppStateSelector((state) => state.configErrors);
	const madeConfigEdits = useAppStateSelector((state) => state.madeConfigEdits);
	const savingConfig = useAppStateSelector((state) => state.savingConfig);
	const updateState = useAppStateSelector((state) => state.updateState);
	const appState = useMemo(
		() => ({
			config,
			configErrors,
			madeConfigEdits,
			savingConfig,
			updateState
		}),
		[config, configErrors, madeConfigEdits, savingConfig, updateState]
	);
	return <SettingsViewLazy appState={appState} />;
});

const BlockLookupStageView = memo(function BlockLookupStageView() {
	const config = useAppStateSelector((state) => state.config);
	const mods = useAppStateSelector((state) => state.mods);
	const updateState = useAppStateSelector((state) => state.updateState);
	const appState = useMemo(
		() => ({
			config,
			mods,
			updateState
		}),
		[config, mods, updateState]
	);
	return <BlockLookupViewLazy appState={appState} />;
});

const ModsBrowserStageView = memo(function ModsBrowserStageView() {
	const activeCollection = useAppStateSelector((state) => state.activeCollection);
	const config = useAppStateSelector((state) => state.config);
	const updateState = useAppStateSelector((state) => state.updateState);
	const appState = useMemo(
		() => ({
			activeCollection,
			config,
			updateState
		}),
		[activeCollection, config, updateState]
	);
	return <ModsBrowserViewLazy appState={appState} />;
});

const PopulationPoolStageView = memo(function PopulationPoolStageView() {
	const config = useAppStateSelector((state) => state.config);
	const updateState = useAppStateSelector((state) => state.updateState);
	const appState = useMemo(
		() => ({
			config,
			updateState
		}),
		[config, updateState]
	);
	return <PopulationPoolViewLazy appState={appState} />;
});

function LoadingStageOutlet() {
	return <Outlet />;
}

function preloadWorkspaceRoutes() {
	void loadSettingsView();
	void loadPopulationPoolView();
	void loadBlockLookupView();
	void loadModsBrowserView();
}

function getWorkspaceStageKey(pathname: string): keyof AppShellMountedStages {
	const routeKind = getAppRouteKind(pathname);
	return routeKind === 'settings'
		? 'settings'
		: routeKind === 'block-lookup'
			? 'blockLookup'
			: routeKind === 'mods-browser'
				? 'modsBrowser'
				: routeKind === 'population-pool'
					? 'populationPool'
					: 'collections';
}

interface AppShellMountedStages {
	blockLookup: boolean;
	collections: boolean;
	modsBrowser: boolean;
	populationPool: boolean;
	settings: boolean;
}

function MenuBarStageView({
	disableNavigation,
	onWorkspacePreview
}: {
	disableNavigation: boolean;
	onWorkspacePreview: (path: string) => void;
}) {
	return <MenuBarLazy disableNavigation={disableNavigation} onWorkspacePreview={onWorkspacePreview} />;
}

type AppShellViewModel = ReturnType<typeof createAppShellViewModel>;

function useMountedWorkspaceStages(currentPathname: string) {
	const [previewPathname, setPreviewPathname] = useReducer((_current: string | null, next: string | null) => next, null);
	const committedPathnameRef = useRef(currentPathname);
	const initialRouteKind = getAppRouteKind(currentPathname);
	const [mountedStages, setMountedStages] = useState<AppShellMountedStages>({
		blockLookup: initialRouteKind === 'block-lookup',
		collections: initialRouteKind === 'collections',
		modsBrowser: initialRouteKind === 'mods-browser',
		populationPool: initialRouteKind === 'population-pool',
		settings: initialRouteKind === 'settings'
	});
	const effectivePathname = previewPathname ?? currentPathname;
	const [previousStagePathname, setPreviousStagePathname] = useState(effectivePathname);
	if (getAppRouteKind(effectivePathname) !== 'loading' && previousStagePathname !== effectivePathname) {
		const stageKey = getWorkspaceStageKey(effectivePathname);
		setPreviousStagePathname(effectivePathname);
		setMountedStages((current) => (current[stageKey] ? current : { ...current, [stageKey]: true }));
	}
	const previewWorkspaceNavigation = useCallback((pathname: string) => {
		if (getAppRouteKind(pathname) !== 'loading') {
			const stageKey = getWorkspaceStageKey(pathname);
			setMountedStages((current) => (current[stageKey] ? current : { ...current, [stageKey]: true }));
			setPreviewPathname(pathname);
		}
	}, []);

	useEffect(() => {
		if (committedPathnameRef.current === currentPathname) {
			return;
		}
		committedPathnameRef.current = currentPathname;
		setPreviewPathname(null);
	}, [currentPathname]);

	return { effectivePathname, mountedStages, previewWorkspaceNavigation };
}

function useSteamworksVerificationRedirect() {
	const navigateApp = useAppStateSelector((state) => state.navigate);
	const updateAppState = useAppStateSelector((state) => state.updateState);
	const initializedConfigs = useAppStateSelector((state) => state.initializedConfigs);
	const navigateToSteamworks = useEffectEvent(() => {
		navigateApp(APP_ROUTES.loadingSteamworks);
	});
	const navigateToInitialSteamworks = useEffectEvent(() => {
		if (!initialSteamworksVerificationRequested && !initializedConfigs) {
			initialSteamworksVerificationRequested = true;
			navigateToSteamworks();
		}
	});
	const startForcedModReload = useEffectEvent(() => {
		updateAppState({ loadingMods: true, forceReloadMods: true });
	});

	useEffect(() => {
		if (api.uiSmokeMode) {
			return undefined;
		}

		const initialSteamworksTimeoutId = window.setTimeout(() => {
			navigateToInitialSteamworks();
		}, 0);
		const unsubscribeModRefresh = api.onModRefreshRequested(() => {
			startForcedModReload();
		});
		const unsubscribeReloadSteamworks = api.onReloadSteamworks(() => {
			navigateToSteamworks();
		});

		return () => {
			window.clearTimeout(initialSteamworksTimeoutId);
			unsubscribeModRefresh();
			unsubscribeReloadSteamworks();
		};
	}, []);
}

function useWorkspaceRoutePreload(isLoadingRoute: boolean) {
	useEffect(() => {
		if (isLoadingRoute) {
			return undefined;
		}

		if (typeof window.requestIdleCallback === 'function') {
			const idleId = window.requestIdleCallback(preloadWorkspaceRoutes, {
				timeout: 1000
			});
			return () => {
				window.cancelIdleCallback(idleId);
			};
		}

		const timeoutId = window.setTimeout(preloadWorkspaceRoutes, 250);
		return () => {
			window.clearTimeout(timeoutId);
		};
	}, [isLoadingRoute]);
}

function AppShellSidebar({
	disableNavigation,
	onWorkspacePreview
}: {
	disableNavigation: boolean;
	onWorkspacePreview: (path: string) => void;
}) {
	const sidebarCollapsed = useAppStateSelector((state) => state.sidebarCollapsed);
	const updateAppState = useAppStateSelector((state) => state.updateState);
	return (
		<aside className={`AppSidebar${sidebarCollapsed ? ' is-collapsed' : ''}`} aria-label="Workspace navigation">
			<Suspense fallback={null}>
				<MenuBarStageView disableNavigation={disableNavigation} onWorkspacePreview={onWorkspacePreview} />
			</Suspense>
			<button
				type="button"
				className="MenuCollapseButton"
				aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
				aria-pressed={sidebarCollapsed}
				onClick={() => {
					updateAppState({ sidebarCollapsed: !sidebarCollapsed });
				}}
			>
				<span className="MenuCollapseButtonIcon t-icon-swap" data-state={sidebarCollapsed ? 'collapsed' : 'expanded'} aria-hidden="true">
					<span className="t-icon" data-icon="collapsed">
						<PanelLeftOpen size={18} />
					</span>
					<span className="t-icon" data-icon="expanded">
						<PanelLeftClose size={18} />
					</span>
				</span>
			</button>
		</aside>
	);
}

interface WorkspaceStageProps extends PropsWithChildren {
	active: boolean;
	detail: string;
	mounted: boolean;
	name: AppViewStageProps['name'];
	overflow?: 'auto' | 'hidden';
	title: string;
}

function WorkspaceStage({ active, children, detail, mounted, name, overflow, title }: WorkspaceStageProps) {
	if (!mounted) {
		return null;
	}
	return (
		<AppViewStage active={active} name={name} overflow={overflow}>
			<Suspense fallback={<ViewStageLoadingFallback title={title} detail={detail} />}>{children}</Suspense>
		</AppViewStage>
	);
}

function AppShellStages({ appShell, mountedStages }: { appShell: AppShellViewModel; mountedStages: AppShellMountedStages }) {
	return (
		<div className="AppViewHost">
			<AppViewStage active={appShell.isLoadingRoute} name="loading">
				{appShell.isLoadingRoute ? <LoadingStageOutlet /> : null}
			</AppViewStage>
			<WorkspaceStage
				active={appShell.showCollections}
				detail="Preparing collections, filters, and validation controls."
				mounted={mountedStages.collections && appShell.hasCollectionWorkspace}
				name="collections"
				title="Loading mod workspace"
			>
				<CollectionsStageView />
			</WorkspaceStage>
			<WorkspaceStage
				active={appShell.showSettings}
				detail="Preparing paths, launch options, and logging controls."
				mounted={mountedStages.settings}
				name="settings"
				overflow="auto"
				title="Loading settings"
			>
				<SettingsStageView />
			</WorkspaceStage>
			<WorkspaceStage
				active={appShell.showBlockLookup}
				detail="Preparing the block alias index and search controls."
				mounted={mountedStages.blockLookup}
				name="block-lookup"
				title="Loading block lookup"
			>
				<BlockLookupStageView />
			</WorkspaceStage>
			<WorkspaceStage
				active={appShell.showModsBrowser}
				detail="Preparing the Workshop catalogue, subscription state, and dependency details."
				mounted={mountedStages.modsBrowser}
				name="mods-browser"
				title="Loading Mods Browser"
			>
				<ModsBrowserStageView />
			</WorkspaceStage>
			<WorkspaceStage
				active={appShell.showPopulationPool}
				detail="Scanning TAC population entries, saved Tech candidates, and Workshop requests."
				mounted={mountedStages.populationPool}
				name="population-pool"
				title="Loading Population Pool"
			>
				<PopulationPoolStageView />
			</WorkspaceStage>
		</div>
	);
}

export function AppShell() {
	const location = useLocation();
	const currentPathname = location.pathname;
	const launchingGame = useAppStateSelector((state) => state.launchingGame);
	const savingConfig = useAppStateSelector((state) => state.savingConfig);
	const madeConfigEdits = useAppStateSelector((state) => state.madeConfigEdits);
	const configErrorCount = useAppStateSelector((state) => Object.keys(state.configErrors || {}).length);
	const activeCollection = useAppStateSelector((state) => state.activeCollection);
	const loadingMods = useAppStateSelector((state) => state.loadingMods);
	const { effectivePathname, mountedStages, previewWorkspaceNavigation } = useMountedWorkspaceStages(currentPathname);
	useSteamworksVerificationRedirect();
	const appShell = createAppShellViewModel({
		activeCollection,
		configErrorCount,
		launchingGame: !!launchingGame,
		loadingMods: !!loadingMods,
		madeConfigEdits: !!madeConfigEdits,
		pathname: effectivePathname,
		savingConfig
	});
	useWorkspaceRoutePreload(appShell.isLoadingRoute);

	return (
		<div className="AppLayout">
			<AppShellSidebar disableNavigation={appShell.disableNavigation} onWorkspacePreview={previewWorkspaceNavigation} />
			<AppShellStages appShell={appShell} mountedStages={mountedStages} />
		</div>
	);
}

export default function App() {
	const navigate = useNavigate();
	const navigateApp = useCallback(
		(path: string) => {
			void navigate(path);
		},
		[navigate]
	);

	return (
		<div className="AppRoot" style={{ ...appCssVariables, width: '100%', height: '100%' }}>
			<AppStateProvider navigate={navigateApp}>
				<AppShell />
				<NotificationViewport />
			</AppStateProvider>
		</div>
	);
}
