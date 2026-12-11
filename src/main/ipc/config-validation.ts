import { Schema } from 'effect';
import type { AppConfig } from 'model';
import { LogLevel, type ValidChannel } from 'shared/ipc';
import { parseEffectIpcPayload } from './ipc-validation';

const appConfigPayloadStruct = Schema.StructWithRest(
	Schema.Struct({
		closeOnLaunch: Schema.Boolean,
		language: Schema.String,
		localDir: Schema.optional(Schema.String),
		gameExec: Schema.String,
		workshopID: Schema.BigInt.check(Schema.isGreaterThanBigInt(0n)),
		activeCollection: Schema.optional(Schema.String),
		extraParams: Schema.optional(Schema.String),
		logParams: Schema.optional(Schema.Record(Schema.String, Schema.String)),
		logLevel: Schema.optional(Schema.String),
		logsDir: Schema.String,
		steamMaxConcurrency: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
		currentPath: Schema.String,
		viewConfigs: Schema.Record(Schema.String, Schema.Unknown),
		ignoredValidationErrors: Schema.instanceOf(Map),
		userOverrides: Schema.instanceOf(Map),
		pureVanilla: Schema.optional(Schema.Boolean),
		treatNuterraSteamBetaAsEquivalent: Schema.Boolean
	}),
	[Schema.Record(Schema.String, Schema.Unknown)]
);

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- every scalar field is validated at runtime; viewConfigs/Map/logLevel stay coarse, so the schema type is aligned with AppConfig once here instead of at each IPC parse.
export const appConfigPayloadSchema = appConfigPayloadStruct as unknown as Schema.Decoder<AppConfig>;

export function parseAppConfigPayload(channel: ValidChannel, payload: unknown): AppConfig {
	return parseEffectIpcPayload(channel, appConfigPayloadSchema, payload);
}

const logLevelPayloadSchema = Schema.Literals([
	LogLevel.ERROR,
	LogLevel.WARN,
	LogLevel.INFO,
	LogLevel.VERBOSE,
	LogLevel.DEBUG,
	LogLevel.SILLY
]);

export function parseLogLevelPayload(channel: ValidChannel, payload: unknown): LogLevel {
	return parseEffectIpcPayload(channel, logLevelPayloadSchema, payload) as LogLevel;
}
