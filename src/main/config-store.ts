import { Cause, Effect } from 'effect';
import log from 'electron-log';
import fs from 'fs';
import path from 'path';

import type { AppConfig } from '../model';
import { normalizeAppConfig } from '../shared/app-config-defaults';
import { toEffectOperationError } from '../shared/effect-errors';
import { fileExistsEffect, readJsonFileEffect, writeUtf8FileAtomicEffect } from './storage';

export function configFilePath(userDataPath: string): string {
	return path.join(userDataPath, 'config.json');
}

export function applyLogLevel(level: log.LogLevel, isDevelopment: boolean) {
	log.transports.file.level = level;
	if (isDevelopment) {
		log.transports.console.level = level;
	}
}

export const readConfigFileEffect = Effect.fnUntraced(function* (
	filepath: string,
	isDevelopment: boolean
): Effect.fn.Return<AppConfig | null, Error> {
	const configExists = yield* fileExistsEffect(filepath);
	if (!configExists) {
		return null;
	}

	return yield* readJsonFileEffect<unknown>(filepath).pipe(
		Effect.map((payload) => {
			if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
				throw new Error('Config file must contain an object');
			}
			const appConfig = normalizeAppConfig(payload, process.platform);
			if (appConfig.logLevel) {
				applyLogLevel(appConfig.logLevel, isDevelopment);
			}
			return appConfig;
		}),
		Effect.mapError((error) => {
			log.error(`Failed to read config file at ${filepath}`);
			log.error(error.cause);
			return toEffectOperationError(`load config file "${filepath}"`, error, `Failed to load config file "${filepath}"`);
		})
	);
});

export function readConfigFile(filepath: string, isDevelopment: boolean): AppConfig | null {
	return Effect.runSync(readConfigFileEffect(filepath, isDevelopment));
}

function isConfigParseFailure(error: unknown): boolean {
	const seen = new Set<unknown>();
	let current: unknown = error;
	while (current && typeof current === 'object' && !seen.has(current)) {
		seen.add(current);
		if (current instanceof SyntaxError) {
			return true;
		}
		const message = 'message' in current && typeof current.message === 'string' ? current.message : '';
		if (message.includes('Config file must contain an object')) {
			return true;
		}
		current = 'cause' in current ? current.cause : undefined;
	}
	return false;
}

// Best-effort: moves a corrupt config aside so startup can fall back to the
// request/default config instead of failing forever.
export function quarantineCorruptConfigFile(filepath: string): string | undefined {
	const quarantinedPath = `${filepath}.corrupt-${Date.now()}`;
	try {
		fs.renameSync(filepath, quarantinedPath);
		return quarantinedPath;
	} catch (error) {
		log.error(`Failed to quarantine corrupt config file at ${filepath}`);
		log.error(error);
		return undefined;
	}
}

// Startup-only read: a config that fails to parse is quarantined and treated
// as missing; non-parse failures still propagate. Other callers keep using
// readConfigFileEffect and see the failure.
export const readConfigFileForStartupEffect = Effect.fnUntraced(function* (
	filepath: string,
	isDevelopment: boolean
): Effect.fn.Return<AppConfig | null, Error> {
	return yield* readConfigFileEffect(filepath, isDevelopment).pipe(
		Effect.catchCause((cause) => {
			if (!isConfigParseFailure(Cause.squash(cause))) {
				return Effect.failCause(cause);
			}
			const quarantinedPath = quarantineCorruptConfigFile(filepath);
			log.error(`Quarantined corrupt config file at ${filepath}${quarantinedPath ? ` to ${quarantinedPath}` : ''}`);
			return Effect.succeed(null);
		})
	);
});

function serializeConfig(config: AppConfig): AppConfig {
	return normalizeAppConfig(config, process.platform);
}

function createSerializedConfigPayload(normalizedConfig: AppConfig): Record<string, unknown> {
	const serializedConfig: Record<string, unknown> = { ...normalizedConfig };
	if (serializedConfig.ignoredValidationErrors) {
		serializedConfig.ignoredValidationErrors = Object.fromEntries(normalizedConfig.ignoredValidationErrors);
	}
	if (serializedConfig.userOverrides) {
		serializedConfig.userOverrides = Object.fromEntries(normalizedConfig.userOverrides);
	}
	if (typeof normalizedConfig.workshopID === 'bigint') {
		serializedConfig.workshopID = normalizedConfig.workshopID.toString();
	}
	return serializedConfig;
}

function stringifySerializedConfigPayload(normalizedConfig: AppConfig): string {
	return JSON.stringify(createSerializedConfigPayload(normalizedConfig), null, 4);
}

export const writeConfigFileEffect = Effect.fnUntraced(function* (
	filepath: string,
	config: AppConfig
): Effect.fn.Return<AppConfig | null, Error> {
	const normalizedConfig = serializeConfig(config);
	return yield* writeUtf8FileAtomicEffect(filepath, stringifySerializedConfigPayload(normalizedConfig)).pipe(
		Effect.as(normalizedConfig),
		Effect.catch((error) => {
			log.error(error.cause);
			return Effect.succeed(null);
		})
	);
});

export function writeConfigFile(filepath: string, config: AppConfig): AppConfig | null {
	return Effect.runSync(writeConfigFileEffect(filepath, config));
}
