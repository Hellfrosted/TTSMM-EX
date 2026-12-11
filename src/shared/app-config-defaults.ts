import { type AppConfig, NLogLevel } from 'model/AppConfig';
import { ModErrorType } from 'model/CollectionValidation';
import type { ModDataOverride } from 'model/Mod';
import { DEFAULT_COLLECTIONS_PATH, getStoredViewPath } from 'shared/app-route-policy';
import { normalizeBlockLookupViewConfig } from 'shared/block-lookup-view-config';
import { LogLevel } from 'shared/ipc';
import { normalizeMainCollectionConfig } from 'shared/main-collection-view-config';
import { normalizeModsBrowserViewConfig } from 'shared/mods-browser-view-config';
import { normalizePopulationPoolViewConfig } from 'shared/population-pool-view-config';

export const DEFAULT_WORKSHOP_ID = BigInt(2790161231);

function getDefaultExecutablePath(platform: string): string {
	switch (platform) {
		case 'win32':
			return `C:\\Program Files (x86)\\Steam\\steamapps\\common\\TerraTech\\TerraTechWin64.exe`;
		case 'darwin':
			return `~/Library/Application Support/Steam/steamapps/common/TerraTech/TerraTechOSX64.app`;
		default:
			return '';
	}
}

function toWorkshopId(value: unknown, fallback: bigint): bigint {
	let parsed: bigint | undefined;
	if (typeof value === 'bigint') {
		parsed = value;
	} else if (typeof value === 'number' && Number.isInteger(value)) {
		parsed = BigInt(value);
	} else if (typeof value === 'string' && /^\d+$/.test(value)) {
		parsed = BigInt(value);
	}

	return parsed !== undefined && parsed > 0n ? parsed : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isModErrorType(value: unknown): value is ModErrorType {
	return value === ModErrorType.INVALID_ID || value === ModErrorType.MISSING_DEPENDENCIES || value === ModErrorType.INCOMPATIBLE_MODS;
}

const NLOG_LEVEL_VALUES: ReadonlySet<string> = new Set(Object.values(NLogLevel));

function isNLogLevel(value: unknown): value is NLogLevel {
	return typeof value === 'string' && NLOG_LEVEL_VALUES.has(value);
}

const LOG_LEVEL_VALUES: ReadonlySet<string> = new Set(Object.values(LogLevel));

function isLogLevel(value: unknown): value is LogLevel {
	return typeof value === 'string' && LOG_LEVEL_VALUES.has(value);
}

function getUnknownEntries(value: unknown): [unknown, unknown][] {
	if (value instanceof Map) {
		const mapEntries: ReadonlyMap<unknown, unknown> = value;
		return Array.from(mapEntries.entries());
	}
	return isRecord(value) ? Object.entries(value) : [];
}

function normalizeIgnoredValidationErrors(value: unknown): AppConfig['ignoredValidationErrors'] {
	const convertedMap: AppConfig['ignoredValidationErrors'] = new Map();
	for (const [key, ignoredErrors] of getUnknownEntries(value)) {
		const errorType = Number(key);
		if (!isModErrorType(errorType)) {
			continue;
		}
		if (!isRecord(ignoredErrors)) {
			continue;
		}
		const ignoredByUid = Object.fromEntries(
			Object.entries(ignoredErrors).flatMap(([uid, ignoredIds]) => {
				if (!Array.isArray(ignoredIds)) {
					return [];
				}
				const normalizedIds = ignoredIds.filter((ignoredId): ignoredId is string => typeof ignoredId === 'string');
				return normalizedIds.length > 0 ? [[uid, normalizedIds]] : [];
			})
		);
		if (Object.keys(ignoredByUid).length > 0) {
			convertedMap.set(errorType, ignoredByUid);
		}
	}
	return convertedMap;
}

function normalizeUserOverrides(value: unknown): AppConfig['userOverrides'] {
	const overrides = getUnknownEntries(value).flatMap(([uid, override]) => {
		if (typeof uid !== 'string' || !isRecord(override)) {
			return [];
		}
		const normalizedOverride: ModDataOverride = {
			...(typeof override.id === 'string' ? { id: override.id } : {}),
			...(Array.isArray(override.tags)
				? {
						tags: override.tags.filter((tag): tag is string => typeof tag === 'string')
					}
				: {})
		};
		return Object.keys(normalizedOverride).length > 0 ? ([[uid, normalizedOverride] as const] as const) : [];
	});
	return new Map(overrides);
}

function normalizeLogParams(value: unknown): AppConfig['logParams'] {
	if (!isRecord(value)) {
		return undefined;
	}
	const entries = Object.entries(value).filter((entry): entry is [string, NLogLevel] => isNLogLevel(entry[1]));
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function normalizeLogLevel(value: unknown): AppConfig['logLevel'] {
	return isLogLevel(value) ? value : undefined;
}

function normalizeViewConfigSection<T>(value: unknown, normalize: (config: object) => T): T | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const normalized = normalize(value);
	return normalized && typeof normalized === 'object' && Object.keys(normalized).length > 0 ? normalized : undefined;
}

function normalizeViewConfigs(value: unknown): AppConfig['viewConfigs'] {
	if (!isRecord(value)) {
		return {};
	}
	const mainConfig = normalizeViewConfigSection(value.main, normalizeMainCollectionConfig);
	const blockLookupConfig = normalizeViewConfigSection(value.blockLookup, normalizeBlockLookupViewConfig);
	const populationPoolConfig = normalizeViewConfigSection(value.populationPool, normalizePopulationPoolViewConfig);
	const modsBrowserConfig = normalizeViewConfigSection(value.modsBrowser, normalizeModsBrowserViewConfig);
	return {
		...(mainConfig ? { main: mainConfig } : {}),
		...(blockLookupConfig ? { blockLookup: blockLookupConfig } : {}),
		...(populationPoolConfig ? { populationPool: populationPoolConfig } : {}),
		...(modsBrowserConfig ? { modsBrowser: modsBrowserConfig } : {})
	};
}

export function createDefaultAppConfig(platform: string): AppConfig {
	return {
		gameExec: getDefaultExecutablePath(platform),
		workshopID: DEFAULT_WORKSHOP_ID,

		logsDir: '',

		closeOnLaunch: false,
		language: 'english',
		treatNuterraSteamBetaAsEquivalent: true,
		activeCollection: undefined,
		steamMaxConcurrency: 5,

		currentPath: DEFAULT_COLLECTIONS_PATH,

		viewConfigs: {},

		ignoredValidationErrors: new Map(),

		userOverrides: new Map()
	};
}

export function normalizeAppConfig(value: Partial<AppConfig> | Record<string, unknown>, platform: string): AppConfig {
	const defaults = createDefaultAppConfig(platform);
	const config = value as Record<string, unknown>;

	return {
		...defaults,
		...config,
		closeOnLaunch: typeof config.closeOnLaunch === 'boolean' ? config.closeOnLaunch : defaults.closeOnLaunch,
		language: typeof config.language === 'string' ? config.language : defaults.language,
		localDir: typeof config.localDir === 'string' ? config.localDir : undefined,
		gameExec: typeof config.gameExec === 'string' ? config.gameExec : defaults.gameExec,
		workshopID: toWorkshopId(config.workshopID, defaults.workshopID),
		activeCollection:
			typeof config.activeCollection === 'string' && config.activeCollection.trim() ? config.activeCollection.trim() : undefined,
		extraParams: typeof config.extraParams === 'string' ? config.extraParams : undefined,
		logParams: normalizeLogParams(config.logParams),
		logLevel: normalizeLogLevel(config.logLevel),
		pureVanilla: typeof config.pureVanilla === 'boolean' ? config.pureVanilla : undefined,
		logsDir: typeof config.logsDir === 'string' ? config.logsDir : defaults.logsDir,
		steamMaxConcurrency:
			typeof config.steamMaxConcurrency === 'number' && Number.isInteger(config.steamMaxConcurrency) && config.steamMaxConcurrency > 0
				? config.steamMaxConcurrency
				: defaults.steamMaxConcurrency,
		currentPath: typeof config.currentPath === 'string' ? getStoredViewPath(config.currentPath) : defaults.currentPath,
		viewConfigs: normalizeViewConfigs(config.viewConfigs),
		ignoredValidationErrors: normalizeIgnoredValidationErrors(config.ignoredValidationErrors),
		userOverrides: normalizeUserOverrides(config.userOverrides),
		treatNuterraSteamBetaAsEquivalent:
			typeof config.treatNuterraSteamBetaAsEquivalent === 'boolean' ? config.treatNuterraSteamBetaAsEquivalent : true
	};
}
