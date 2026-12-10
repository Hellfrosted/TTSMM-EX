import { Schema } from 'effect';
import type { ModCollection } from 'model';
import { type CollectionContentSaveRequest, collectionContentSaveRequestSchema } from 'shared/collection-content-save';
import type {
	CollectionLifecycleBaseRequest,
	CreateCollectionLifecycleRequest,
	DuplicateCollectionLifecycleRequest,
	RenameCollectionLifecycleRequest,
	SwitchCollectionLifecycleRequest
} from 'shared/collection-lifecycle';
import { collectionModsSchema, storedCollectionModsSchema } from 'shared/collection-payload';
import type { ValidChannel } from 'shared/ipc';
import type { StartupCollectionResolutionRequest } from 'shared/startup-collection-resolution';
import { appConfigPayloadSchema } from './config-validation';
import { parseEffectIpcPayload } from './ipc-validation';

const collectionNameSchema = Schema.String;
const modCollectionSchema = Schema.Struct({
	name: collectionNameSchema,
	mods: collectionModsSchema
});
const storedModCollectionSchema = Schema.Struct({
	mods: storedCollectionModsSchema
});
const collectionLifecycleBaseRequestSchema = Schema.Struct({
	config: appConfigPayloadSchema,
	dirtyCollection: Schema.optional(modCollectionSchema)
});
const createCollectionLifecycleRequestSchema = Schema.Struct({
	config: appConfigPayloadSchema,
	dirtyCollection: Schema.optional(modCollectionSchema),
	name: collectionNameSchema,
	mods: Schema.optional(collectionModsSchema)
});
const namedCollectionLifecycleRequestSchema = Schema.Struct({
	config: appConfigPayloadSchema,
	dirtyCollection: Schema.optional(modCollectionSchema),
	name: collectionNameSchema
});
const startupCollectionResolutionRequestSchema = Schema.Struct({
	config: appConfigPayloadSchema
});

export function parseCollectionNamePayload(channel: ValidChannel, payload: unknown): string {
	return parseEffectIpcPayload(channel, collectionNameSchema, payload);
}

export function parseStoredModCollectionPayload(channel: ValidChannel, payload: unknown): Pick<ModCollection, 'mods'> {
	const collection = parseEffectIpcPayload(channel, storedModCollectionSchema, payload);
	return { mods: [...new Set(collection.mods)] };
}

export function parseCollectionContentSaveRequest(channel: ValidChannel, payload: unknown): CollectionContentSaveRequest {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Effect Schema decode validates the payload at runtime; the assertion only bridges readonly schema arrays to the mutable contract type.
	return parseEffectIpcPayload(channel, collectionContentSaveRequestSchema, payload) as CollectionContentSaveRequest;
}

export function parseCreateCollectionLifecycleRequest(channel: ValidChannel, payload: unknown): CreateCollectionLifecycleRequest {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unsafe-enum-assignment -- Effect Schema decode validates the payload at runtime; the assertion only bridges the schema-inferred types (readonly arrays, string logLevel) to the contract types.
	return parseEffectIpcPayload(channel, createCollectionLifecycleRequestSchema, payload) as CreateCollectionLifecycleRequest;
}

export function parseDuplicateCollectionLifecycleRequest(channel: ValidChannel, payload: unknown): DuplicateCollectionLifecycleRequest {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unsafe-enum-assignment -- Effect Schema decode validates the payload at runtime; the assertion only bridges the schema-inferred types (readonly arrays, string logLevel) to the contract types.
	return parseEffectIpcPayload(channel, namedCollectionLifecycleRequestSchema, payload) as DuplicateCollectionLifecycleRequest;
}

export function parseRenameCollectionLifecycleRequest(channel: ValidChannel, payload: unknown): RenameCollectionLifecycleRequest {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unsafe-enum-assignment -- Effect Schema decode validates the payload at runtime; the assertion only bridges the schema-inferred types (readonly arrays, string logLevel) to the contract types.
	return parseEffectIpcPayload(channel, namedCollectionLifecycleRequestSchema, payload) as RenameCollectionLifecycleRequest;
}

export function parseDeleteCollectionLifecycleRequest(channel: ValidChannel, payload: unknown): CollectionLifecycleBaseRequest {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unsafe-enum-assignment -- Effect Schema decode validates the payload at runtime; the assertion only bridges the schema-inferred types (readonly arrays, string logLevel) to the contract types.
	return parseEffectIpcPayload(channel, collectionLifecycleBaseRequestSchema, payload) as CollectionLifecycleBaseRequest;
}

export function parseSwitchCollectionLifecycleRequest(channel: ValidChannel, payload: unknown): SwitchCollectionLifecycleRequest {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unsafe-enum-assignment -- Effect Schema decode validates the payload at runtime; the assertion only bridges the schema-inferred types (readonly arrays, string logLevel) to the contract types.
	return parseEffectIpcPayload(channel, namedCollectionLifecycleRequestSchema, payload) as SwitchCollectionLifecycleRequest;
}

export function parseStartupCollectionResolutionRequest(channel: ValidChannel, payload: unknown): StartupCollectionResolutionRequest {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unsafe-enum-assignment -- Effect Schema decode validates the payload at runtime; the assertion only bridges the schema-inferred types (readonly arrays, string logLevel) to the contract types.
	return parseEffectIpcPayload(channel, startupCollectionResolutionRequestSchema, payload) as StartupCollectionResolutionRequest;
}
