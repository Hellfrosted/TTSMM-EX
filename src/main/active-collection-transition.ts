import { Effect } from 'effect';
import type { AppConfig, ModCollection } from '../model';
import type { CollectionLifecycleFailureCode, CollectionLifecycleResult } from '../shared/collection-lifecycle';
import { collectionNamesEqual } from '../shared/collection-name';
import type { StartupCollectionResolutionResult } from '../shared/startup-collection-resolution';
import {
	createActiveCollectionLifecycleState,
	createDefaultActiveCollection,
	persistActiveCollectionConfig,
	persistActiveCollectionFile,
	persistActiveCollectionSelection,
	readSavedActiveCollections,
	selectReplacementActiveCollection
} from './active-collection-persistence';
import { deleteCollectionFileEffect, readCollectionFileEffect, renameCollectionFileEffect } from './collection-store';

interface ActiveCollectionTransitionBaseRequest {
	config: AppConfig;
	dirtyCollection?: ModCollection;
}

interface CreateActiveCollectionTransitionRequest extends ActiveCollectionTransitionBaseRequest {
	collection: ModCollection;
}

interface SwitchActiveCollectionTransitionRequest extends ActiveCollectionTransitionBaseRequest {
	name: string;
}

interface RenameActiveCollectionTransitionRequest {
	config: AppConfig;
	activeCollection: ModCollection;
	name: string;
}

interface DeleteActiveCollectionTransitionRequest {
	config: AppConfig;
	activeCollection: ModCollection;
}

interface ResolveStartupActiveCollectionTransitionRequest {
	config: AppConfig;
}

export function createCollectionLifecycleFailure(code: CollectionLifecycleFailureCode, message: string): CollectionLifecycleResult {
	return {
		ok: false,
		code,
		message
	};
}

const persistDirtyActiveCollection = Effect.fnUntraced(function* (
	userDataPath: string,
	dirtyCollection: ModCollection | undefined
): Effect.fn.Return<CollectionLifecycleResult | undefined> {
	if (!dirtyCollection) {
		return undefined;
	}

	if (!(yield* persistActiveCollectionFile(userDataPath, dirtyCollection))) {
		return createCollectionLifecycleFailure('dirty-collection-write-failed', `Failed to save collection ${dirtyCollection.name}`);
	}

	return undefined;
});

function createActiveCollectionTransitionSuccess(
	config: AppConfig,
	activeCollection: ModCollection,
	collections: ModCollection[]
): CollectionLifecycleResult {
	return {
		ok: true,
		...createActiveCollectionLifecycleState({
			activeCollection,
			collections,
			config
		})
	};
}

type ActiveCollectionActivationFailureCode = 'collection-read-failed' | 'config-write-failed';

interface ActiveCollectionCompensation {
	compensate: (userDataPath: string) => Effect.Effect<boolean, Error>;
	message: (code: ActiveCollectionActivationFailureCode) => string;
}

interface DeleteActiveCollectionCompensationRequest {
	activeCollection: ModCollection;
	createdFallback: boolean;
	replacementCollection?: ModCollection;
}

interface RenameActiveCollectionCompensationRequest {
	activeCollection: ModCollection;
	name: string;
	renamedCollection: ModCollection;
}

interface ActiveCollectionCompensationTable {
	create: (collection: ModCollection) => ActiveCollectionCompensation;
	delete: (request: DeleteActiveCollectionCompensationRequest) => ActiveCollectionCompensation;
	rename: (request: RenameActiveCollectionCompensationRequest) => ActiveCollectionCompensation;
	switch: (name: string) => ActiveCollectionCompensation;
}

const activeCollectionCompensations: ActiveCollectionCompensationTable = {
	create: (collection) => ({
		compensate: (userDataPath) => deleteCollectionFileEffect(userDataPath, collection.name),
		message: () => `Created collection ${collection.name} but failed to activate it`
	}),
	delete: (request) => ({
		compensate: (userDataPath) =>
			Effect.gen(function* () {
				if (request.createdFallback && request.replacementCollection) {
					yield* deleteCollectionFileEffect(userDataPath, request.replacementCollection.name);
				}
				return yield* persistActiveCollectionFile(userDataPath, request.activeCollection);
			}),
		message: () => `Failed to activate the replacement for ${request.activeCollection.name}`
	}),
	rename: (request) => ({
		compensate: (userDataPath) => renameCollectionFileEffect(userDataPath, request.renamedCollection, request.activeCollection.name),
		message: () => `Failed to activate renamed collection ${request.name}`
	}),
	switch: (name) => ({
		compensate: () => Effect.succeed(true),
		message: (code) => (code === 'collection-read-failed' ? 'Failed to read saved collections' : `Failed to switch to collection ${name}`)
	})
};

const failActiveCollectionWithCompensation = Effect.fnUntraced(function* (
	userDataPath: string,
	compensation: ActiveCollectionCompensation,
	code: CollectionLifecycleFailureCode,
	message: string
): Effect.fn.Return<CollectionLifecycleResult, Error> {
	const rolledBack = yield* compensation.compensate(userDataPath);
	return createCollectionLifecycleFailure(rolledBack ? code : 'rollback-failed', message);
});

const activateActiveCollection = Effect.fnUntraced(function* (
	userDataPath: string,
	config: AppConfig,
	activeCollection: ModCollection,
	compensation: ActiveCollectionCompensation
): Effect.fn.Return<CollectionLifecycleResult, Error> {
	const collections = yield* readSavedActiveCollections(userDataPath).pipe(
		Effect.map((value) => ({ ok: true as const, value })),
		Effect.catch(() => Effect.succeed({ ok: false as const }))
	);
	if (!collections.ok) {
		return yield* failActiveCollectionWithCompensation(
			userDataPath,
			compensation,
			'collection-read-failed',
			compensation.message('collection-read-failed')
		);
	}
	const persistedConfig = yield* persistActiveCollectionSelection(userDataPath, config, activeCollection.name);
	if (!persistedConfig) {
		yield* persistActiveCollectionConfig(userDataPath, config);
		return yield* failActiveCollectionWithCompensation(
			userDataPath,
			compensation,
			'config-write-failed',
			compensation.message('config-write-failed')
		);
	}

	return createActiveCollectionTransitionSuccess(persistedConfig, activeCollection, collections.value);
});

export const createActiveCollectionTransition = Effect.fnUntraced(function* (
	userDataPath: string,
	request: CreateActiveCollectionTransitionRequest
): Effect.fn.Return<CollectionLifecycleResult, Error> {
	const dirtyFailure = yield* persistDirtyActiveCollection(userDataPath, request.dirtyCollection);
	if (dirtyFailure) {
		return dirtyFailure;
	}

	if (!(yield* persistActiveCollectionFile(userDataPath, request.collection))) {
		return createCollectionLifecycleFailure('collection-write-failed', `Failed to create collection ${request.collection.name}`);
	}

	return yield* activateActiveCollection(
		userDataPath,
		request.config,
		request.collection,
		activeCollectionCompensations.create(request.collection)
	);
});

export const switchActiveCollectionTransition = Effect.fnUntraced(function* (
	userDataPath: string,
	request: SwitchActiveCollectionTransitionRequest
): Effect.fn.Return<CollectionLifecycleResult, Error> {
	const dirtyFailure = yield* persistDirtyActiveCollection(userDataPath, request.dirtyCollection);
	if (dirtyFailure) {
		return dirtyFailure;
	}

	const targetCollection = yield* readCollectionFileEffect(userDataPath, request.name);
	if (!targetCollection) {
		return createCollectionLifecycleFailure('missing-target-collection', `Collection ${request.name} does not exist`);
	}

	return yield* activateActiveCollection(
		userDataPath,
		request.config,
		targetCollection,
		activeCollectionCompensations.switch(request.name)
	);
});

export const renameActiveCollectionTransition = Effect.fnUntraced(function* (
	userDataPath: string,
	request: RenameActiveCollectionTransitionRequest
): Effect.fn.Return<CollectionLifecycleResult, Error> {
	if (!(yield* renameCollectionFileEffect(userDataPath, request.activeCollection, request.name))) {
		return createCollectionLifecycleFailure(
			'collection-write-failed',
			`Failed to rename collection ${request.activeCollection.name} to ${request.name}`
		);
	}

	const renamedCollection = {
		...request.activeCollection,
		name: request.name
	};
	return yield* activateActiveCollection(
		userDataPath,
		request.config,
		renamedCollection,
		activeCollectionCompensations.rename({
			activeCollection: request.activeCollection,
			name: request.name,
			renamedCollection
		})
	);
});

export const deleteActiveCollectionTransition = Effect.fnUntraced(function* (
	userDataPath: string,
	request: DeleteActiveCollectionTransitionRequest
): Effect.fn.Return<CollectionLifecycleResult, Error> {
	if (!(yield* deleteCollectionFileEffect(userDataPath, request.activeCollection.name))) {
		return createCollectionLifecycleFailure('collection-delete-failed', 'Failed to delete collection');
	}

	let replacement: { collection: ModCollection; createdFallback: boolean } | undefined;
	replacement = yield* selectReplacementActiveCollection(userDataPath, request.activeCollection.name).pipe(
		Effect.catch(() => Effect.void.pipe(Effect.as(undefined as { collection: ModCollection; createdFallback: boolean } | undefined)))
	);
	if (!replacement) {
		return yield* failActiveCollectionWithCompensation(
			userDataPath,
			activeCollectionCompensations.delete({
				activeCollection: request.activeCollection,
				createdFallback: false
			}),
			'missing-target-collection',
			'Failed to select a replacement collection'
		);
	}

	if (replacement.createdFallback && !(yield* persistActiveCollectionFile(userDataPath, replacement.collection))) {
		return yield* failActiveCollectionWithCompensation(
			userDataPath,
			activeCollectionCompensations.delete({
				activeCollection: request.activeCollection,
				createdFallback: true,
				replacementCollection: replacement.collection
			}),
			'collection-write-failed',
			`Failed to create replacement collection ${replacement.collection.name}`
		);
	}

	return yield* activateActiveCollection(
		userDataPath,
		request.config,
		replacement.collection,
		activeCollectionCompensations.delete({
			activeCollection: request.activeCollection,
			createdFallback: replacement.createdFallback,
			replacementCollection: replacement.collection
		})
	);
});

function createStartupCollectionFailure(
	code: CollectionLifecycleFailureCode | 'collection-read-failed',
	message: string
): StartupCollectionResolutionResult {
	return {
		ok: false,
		code,
		message
	};
}

function createStartupTransitionSuccess(
	config: AppConfig,
	activeCollection: ModCollection,
	collections: ModCollection[]
): StartupCollectionResolutionResult {
	return {
		ok: true,
		...createActiveCollectionLifecycleState({
			activeCollection,
			collections,
			config,
			sort: true
		})
	};
}

export const resolveStartupActiveCollectionTransition = Effect.fnUntraced(function* (
	userDataPath: string,
	request: ResolveStartupActiveCollectionTransitionRequest
): Effect.fn.Return<StartupCollectionResolutionResult, Error> {
	let collections: ModCollection[];
	const collectionsResult = yield* readSavedActiveCollections(userDataPath, { sort: true }).pipe(
		Effect.match({
			onSuccess: (savedCollections) => ({ ok: true as const, collections: savedCollections }),
			onFailure: (error) => ({
				ok: false as const,
				failure: createStartupCollectionFailure(
					'collection-read-failed',
					error instanceof Error ? error.message : 'Failed to load collection'
				)
			})
		})
	);
	if (!collectionsResult.ok) {
		return collectionsResult.failure;
	}
	collections = collectionsResult.collections;

	if (request.config.activeCollection) {
		const activeCollection = collections.find((collection) => collectionNamesEqual(collection.name, request.config.activeCollection ?? ''));
		if (activeCollection) {
			return createStartupTransitionSuccess(request.config, activeCollection, collections);
		}
	}

	const fallbackCollection = collections[0];
	if (fallbackCollection) {
		const persistedConfig = yield* persistActiveCollectionSelection(userDataPath, request.config, fallbackCollection.name);
		if (!persistedConfig) {
			return createStartupCollectionFailure(
				'config-write-failed',
				`Failed to persist repaired active collection ${fallbackCollection.name}`
			);
		}

		return createStartupTransitionSuccess(persistedConfig, fallbackCollection, collections);
	}

	const defaultCollection = createDefaultActiveCollection();
	if (!(yield* persistActiveCollectionFile(userDataPath, defaultCollection))) {
		return createStartupCollectionFailure('collection-write-failed', 'Failed to persist the default collection during boot');
	}

	const persistedConfig = yield* persistActiveCollectionSelection(userDataPath, request.config, defaultCollection.name);
	if (!persistedConfig) {
		yield* deleteCollectionFileEffect(userDataPath, defaultCollection.name);
		return createStartupCollectionFailure('config-write-failed', 'Failed to persist the default active collection during boot');
	}

	return createStartupTransitionSuccess(persistedConfig, defaultCollection, [defaultCollection]);
});
