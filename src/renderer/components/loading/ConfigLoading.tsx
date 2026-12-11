import { Effect } from 'effect';
import { type AppConfig, AppConfigKeys } from 'model/AppConfig';
import type { AppState } from 'model/AppState';
import { useEffect, useEffectEvent, useReducer } from 'react';
import api from 'renderer/Api';
import { applyAuthoritativeCollectionState } from 'renderer/authoritative-collection-state';
import { DEFAULT_CONFIG } from 'renderer/Constants';
import { applyAuthoritativeCollectionStateToCache } from 'renderer/collection-cache';
import { readConfigCache } from 'renderer/config-cache';
import { RendererElectron, type RendererElectron as RendererElectronService, runRenderer } from 'renderer/runtime';
import { describeStartupBootError, resolveStartupNavigation, shouldAutoDiscoverGameExec } from 'renderer/startup-loading';
import { useAppStateSelector } from 'renderer/state/app-state';
import { tryWriteConfig } from 'renderer/util/config-write';
import { formatErrorMessage } from 'renderer/util/error-message';
import { validateSettingsPath } from 'renderer/util/Validation';
import { toEffectOperationError } from 'shared/effect-errors';
import StatusCallout from '../StatusCallout';
import {
	StartupActions,
	StartupCard,
	StartupEyebrow,
	StartupIntro,
	StartupProgressBar,
	StartupScreen,
	StartupStatusCard,
	StartupStatusContent,
	StartupStatusDetail,
	StartupStatusIcon,
	StartupStatusTitle,
	StartupTitle
} from './StartupPrimitives';

const validateAppConfig = Effect.fnUntraced(function* (
	config: AppConfig
): Effect.fn.Return<{ [field: string]: string } | undefined, unknown, RendererElectronService> {
	const errors: { [field: string]: string } = {};
	const renderer = yield* RendererElectron;
	const platform = renderer.electron.platform;
	const checks: {
		field: AppConfigKeys;
		label: string;
		task: Effect.Effect<string | undefined, unknown, RendererElectronService> | undefined;
	}[] = [
		...(platform === 'linux'
			? []
			: [
					{
						field: AppConfigKeys.GAME_EXEC,
						label: 'TerraTech executable',
						task: validateSettingsPath(AppConfigKeys.GAME_EXEC, config.gameExec)
					}
				]),
		{
			field: AppConfigKeys.LOCAL_DIR,
			label: 'TerraTech Local Mods directory',
			task: config.localDir && config.localDir.length > 0 ? validateSettingsPath(AppConfigKeys.LOCAL_DIR, config.localDir) : undefined
		}
	];
	let failed = false;
	const results = yield* Effect.all(
		checks.map((check) =>
			(check.task ?? Effect.void.pipe(Effect.as<string | undefined>(undefined))).pipe(
				Effect.map((value) => ({ ok: true as const, value })),
				Effect.catch(() => Effect.succeed({ ok: false as const }))
			)
		),
		{ concurrency: checks.length }
	);
	results.forEach((result, index) => {
		const check = checks[index];
		if (!result.ok) {
			errors[check.field] = `Unexpected error checking ${check.field} path (${check.label})`;
			failed = true;
		} else if (result.value !== undefined) {
			errors[check.field] = result.value;
			failed = true;
		}
	});

	if (failed) {
		return errors;
	}
	return {};
});

interface ConfigLoadingState {
	bootPersistenceError?: string;
	bootResolved: boolean;
	configLoadError?: string;
	loadedCollections: number;
	loadingConfig: boolean;
	totalCollections: number;
	updatingSteamMod: boolean;
	userDataPathLoaded: boolean;
	userDataPathError?: string;
}

const INITIAL_CONFIG_LOADING_STATE: ConfigLoadingState = {
	bootPersistenceError: undefined,
	bootResolved: false,
	configLoadError: undefined,
	loadedCollections: 0,
	loadingConfig: true,
	totalCollections: -1,
	updatingSteamMod: true,
	userDataPathLoaded: false,
	userDataPathError: undefined
};

type ConfigLoadingAction =
	| { type: 'user-data-path-failed'; message: string }
	| { type: 'config-load-failed'; message: string }
	| { type: 'config-loaded' }
	| { type: 'user-data-path-loaded' }
	| { type: 'steam-mod-updated' }
	| { type: 'boot-persistence-failed'; message: string }
	| { type: 'boot-started' }
	| { type: 'collections-loaded'; totalCollections: number };

function reduceConfigLoadingState(state: ConfigLoadingState, action: ConfigLoadingAction): ConfigLoadingState {
	switch (action.type) {
		case 'user-data-path-failed':
			return {
				...state,
				userDataPathError: action.message
			};
		case 'config-load-failed':
			return {
				...state,
				configLoadError: action.message,
				loadingConfig: false
			};
		case 'config-loaded':
			return {
				...state,
				loadingConfig: false
			};
		case 'user-data-path-loaded':
			return {
				...state,
				userDataPathLoaded: true
			};
		case 'steam-mod-updated':
			return {
				...state,
				updatingSteamMod: false
			};
		case 'boot-persistence-failed':
			return {
				...state,
				bootPersistenceError: action.message
			};
		case 'boot-started':
			return {
				...state,
				bootResolved: true
			};
		case 'collections-loaded':
			return {
				...state,
				loadedCollections: action.totalCollections,
				totalCollections: action.totalCollections
			};
	}
	return state;
}

function getConfigLoadingBootError(state: ConfigLoadingState) {
	return state.configLoadError || state.bootPersistenceError || state.userDataPathError;
}

function canResolveStartupBoot(state: ConfigLoadingState) {
	return (
		!state.bootResolved &&
		!state.bootPersistenceError &&
		!state.configLoadError &&
		!state.userDataPathError &&
		state.userDataPathLoaded &&
		!state.updatingSteamMod &&
		!state.loadingConfig
	);
}

function getConfigLoadingProgress(state: ConfigLoadingState, bootError: string | undefined) {
	if (bootError) {
		return 100;
	}
	if (state.bootResolved && state.totalCollections > 0) {
		return Math.ceil((100 * state.loadedCollections) / state.totalCollections);
	}
	if (state.bootResolved) {
		return 88;
	}
	if (state.loadingConfig) {
		return state.userDataPathLoaded ? 42 : 18;
	}
	if (state.updatingSteamMod) {
		return 64;
	}
	return 78;
}

function getConfigLoadingStatusLabel(
	state: ConfigLoadingState,
	describedBootError: ReturnType<typeof describeStartupBootError> | undefined
) {
	if (describedBootError) {
		return describedBootError.title || 'Startup needs attention';
	}
	if (!state.userDataPathLoaded) {
		return 'Finding the app data folder';
	}
	if (state.loadingConfig) {
		return 'Reading saved settings';
	}
	if (state.updatingSteamMod) {
		return 'Preparing Steam Workshop defaults';
	}
	return 'Resolving saved collections';
}

function getConfigLoadingStatusDetail(
	state: ConfigLoadingState,
	bootError: string | undefined,
	describedBootError: ReturnType<typeof describeStartupBootError> | undefined
) {
	if (bootError) {
		return describedBootError?.detail || 'Fix the issue below before the app can continue.';
	}
	if (state.totalCollections > 0) {
		return `Loaded ${state.loadedCollections} of ${state.totalCollections} saved collection${state.totalCollections === 1 ? '' : 's'}.`;
	}
	if (!state.userDataPathLoaded) {
		return 'Locating the folder where TTSMM-EX stores settings and collections.';
	}
	if (state.loadingConfig) {
		return 'Checking stored paths and first-launch defaults before the workspace opens.';
	}
	return 'Checking the active collection and saved collection files.';
}

function getConfigLoadingViewModel(state: ConfigLoadingState) {
	const bootError = getConfigLoadingBootError(state);
	const describedBootError = bootError ? describeStartupBootError(bootError) : undefined;

	return {
		bootError,
		describedBootError,
		percent: getConfigLoadingProgress(state, bootError),
		statusLabel: getConfigLoadingStatusLabel(state, describedBootError),
		statusDetail: getConfigLoadingStatusDetail(state, bootError, describedBootError)
	};
}

const resolveConfigLoadingBoot = Effect.fnUntraced(function* ({
	config,
	configErrors,
	dispatchLoading,
	haltBootOnPersistenceFailure,
	navigateApp,
	updateAppState
}: {
	config: AppConfig;
	configErrors: AppState['configErrors'];
	dispatchLoading: (action: ConfigLoadingAction) => void;
	haltBootOnPersistenceFailure: (message: string) => void;
	navigateApp: AppState['navigate'];
	updateAppState: AppState['updateState'];
}): Effect.fn.Return<void> {
	const result = yield* Effect.tryPromise({
		try: () => api.resolveStartupCollection({ config }),
		catch: (error) => toEffectOperationError('resolve startup collection', error)
	}).pipe(
		Effect.catch((error) => {
			api.logger.error(error);
			haltBootOnPersistenceFailure(formatErrorMessage(error));
			return Effect.void;
		})
	);
	if (!result) {
		return;
	}
	if (!result.ok) {
		haltBootOnPersistenceFailure(result.message);
		return;
	}

	dispatchLoading({
		type: 'collections-loaded',
		totalCollections: result.collectionNames.length
	});
	const navigation = resolveStartupNavigation(result.config, configErrors);
	const authoritativeResult = {
		...result,
		config: navigation.config
	};
	applyAuthoritativeCollectionState(authoritativeResult, {
		syncCache: applyAuthoritativeCollectionStateToCache,
		updateState: (update) => updateAppState({ ...update, loadingMods: navigation.loadingMods })
	});
	navigateApp(navigation.path);
});

export default function ConfigLoading() {
	const config = useAppStateSelector((state) => state.config);
	const configErrors = useAppStateSelector((state) => state.configErrors);
	const navigateApp = useAppStateSelector((state) => state.navigate);
	const updateAppState = useAppStateSelector((state) => state.updateState);
	const [state, dispatchLoading] = useReducer(reduceConfigLoadingState, INITIAL_CONFIG_LOADING_STATE);

	const readUserDataPath = useEffectEvent(async () => {
		try {
			const path = await api.getUserDataPath();
			updateAppState({ userDataPath: path });
			dispatchLoading({ type: 'user-data-path-loaded' });
		} catch (error) {
			api.logger.error(error);
			dispatchLoading({
				type: 'user-data-path-failed',
				message: formatErrorMessage(error)
			});
		}
	});

	const validateConfig = useEffectEvent(async (nextConfig: AppConfig) => {
		updateAppState({ configErrors: {} });
		try {
			const result = await runRenderer(validateAppConfig(nextConfig));
			updateAppState({ configErrors: result });
		} catch (error) {
			api.logger.error(error);
			updateAppState({
				configErrors: {
					undefined: `Internal exception while validating AppConfig:\n${formatErrorMessage(error)}`
				}
			});
		} finally {
			dispatchLoading({ type: 'config-loaded' });
		}
	});

	const populateDiscoveredGameExec = useEffectEvent(async (baseConfig: AppConfig, hasStoredConfig: boolean) => {
		if (!shouldAutoDiscoverGameExec(baseConfig, hasStoredConfig, api.platform)) {
			return baseConfig;
		}

		try {
			const discoveredGameExec = await api.discoverGameExecutable();
			if (!discoveredGameExec || discoveredGameExec === baseConfig.gameExec) {
				return baseConfig;
			}

			const nextConfig = {
				...baseConfig,
				gameExec: discoveredGameExec
			};
			const persisted = await tryWriteConfig(nextConfig, baseConfig);
			if (!persisted) {
				api.logger.warn(`Failed to persist auto-discovered TerraTech executable: ${discoveredGameExec}`);
				return baseConfig;
			}
			return nextConfig;
		} catch (error) {
			api.logger.error('Failed to auto-discover TerraTech executable');
			api.logger.error(error);
			return baseConfig;
		}
	});

	const readConfig = useEffectEvent(async () => {
		try {
			const response = await readConfigCache();
			if (response) {
				const discoveredConfig = await populateDiscoveredGameExec(response, true);
				updateAppState({ config: discoveredConfig });
				await validateConfig(discoveredConfig);
			} else {
				api.logger.info('No config present - using default config');
				const discoveredConfig = await populateDiscoveredGameExec(DEFAULT_CONFIG, false);
				updateAppState({ config: discoveredConfig });
				await validateConfig(discoveredConfig);
			}
		} catch (error) {
			api.logger.error(error);
			dispatchLoading({
				type: 'config-load-failed',
				message: formatErrorMessage(error)
			});
		}
	});

	const updateSteamMod = useEffectEvent(() => {
		dispatchLoading({ type: 'steam-mod-updated' });
	});

	const haltBootOnPersistenceFailure = useEffectEvent((message: string) => {
		api.logger.warn(message);
		dispatchLoading({ type: 'boot-persistence-failed', message });
	});

	const resolveBoot = useEffectEvent(async () => {
		await Effect.runPromise(
			resolveConfigLoadingBoot({
				config,
				configErrors,
				dispatchLoading,
				haltBootOnPersistenceFailure,
				navigateApp,
				updateAppState
			})
		);
	});

	useEffect(() => {
		void readUserDataPath();
		void readConfig();
		updateSteamMod();
	}, []);

	useEffect(() => {
		if (!canResolveStartupBoot(state)) {
			return;
		}

		dispatchLoading({ type: 'boot-started' });
		void resolveBoot();
	}, [state]);

	const { bootError, describedBootError, percent, statusLabel, statusDetail } = getConfigLoadingViewModel(state);

	return (
		<StartupScreen>
			<StartupCard aria-labelledby="boot-title">
				<StartupEyebrow>Startup</StartupEyebrow>
				<StartupTitle id="boot-title">Preparing TTSMM-EX</StartupTitle>
				<StartupIntro>
					Restoring your saved configuration, checking required paths, and loading your collections before the mod workspace appears.
				</StartupIntro>
				<StartupStatusCard aria-live="polite" role="status" error={!!bootError}>
					<StartupStatusContent>
						<StartupStatusIcon status={bootError ? 'error' : 'loading'} />
						<span>
							<StartupStatusTitle>{statusLabel}</StartupStatusTitle>
							<StartupStatusDetail>{statusDetail}</StartupStatusDetail>
						</span>
					</StartupStatusContent>
				</StartupStatusCard>
				<StartupProgressBar
					label="Configuration startup progress"
					percent={percent}
					showInfo={!bootError}
					status={bootError ? 'exception' : 'active'}
				/>
				{bootError ? (
					<StartupActions>
						<StatusCallout tone="error" heading={describedBootError?.title || 'Resolve this before continuing'}>
							{describedBootError?.detail || bootError}
						</StatusCallout>
					</StartupActions>
				) : null}
			</StartupCard>
		</StartupScreen>
	);
}
