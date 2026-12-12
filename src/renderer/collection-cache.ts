import { Effect } from 'effect';
import * as AtomRef from 'effect/reactivity/AtomRef';
import type { ModCollection } from 'model/ModCollection';
import type { AuthoritativeCollectionState } from 'renderer/authoritative-collection-state';
import type { CollectionContentSaveResult } from 'shared/collection-content-save';
import { createCollectionContentSaveRequest } from 'shared/collection-content-save';
import type { CollectionLifecycleResult } from 'shared/collection-lifecycle';
import { toEffectOperationError } from 'shared/effect-errors';
import { useCacheMutation } from './cache-mutation';
import { setConfigCacheData } from './config-cache';
import { RendererElectron, runRenderer } from './runtime';

interface CollectionCacheState {
	collectionNames: string[] | undefined;
	collections: Map<string, ModCollection | null>;
}

const collectionCacheRef = AtomRef.make<CollectionCacheState>({
	collectionNames: undefined,
	collections: new Map()
});

function setCollectionCacheData(state: CollectionCacheState) {
	collectionCacheRef.set({
		collectionNames: state.collectionNames,
		collections: new Map(state.collections)
	});
}

function updateCollectionCache(update: (state: CollectionCacheState) => CollectionCacheState) {
	setCollectionCacheData(update(collectionCacheRef.value));
}

const updateCollectionEffect = Effect.fnUntraced(function* (
	collection: ModCollection
): Effect.fn.Return<CollectionContentSaveResult, unknown, RendererElectron> {
	const renderer = yield* RendererElectron;
	return yield* Effect.tryPromise({
		try: () => renderer.electron.updateCollection(createCollectionContentSaveRequest(collection)),
		catch: (error) => toEffectOperationError(`update collection "${collection.name}"`, error)
	});
});

function updateCollectionMutationFn(collection: ModCollection): Promise<CollectionContentSaveResult> {
	return runRenderer(updateCollectionEffect(collection));
}

function applyCollectionContentSaveResultToCache(result: Extract<CollectionContentSaveResult, { ok: true }>) {
	updateCollectionCache((state) => ({
		...state,
		collections: new Map(state.collections).set(result.collection.name, result.collection)
	}));
}

export function useUpdateCollectionMutation() {
	return useCacheMutation(updateCollectionMutationFn, (result) => {
		if (result.ok) {
			applyCollectionContentSaveResultToCache(result);
		}
	});
}

export function applyAuthoritativeCollectionStateToCache(result: AuthoritativeCollectionState) {
	setConfigCacheData(result.config);
	setCollectionCacheData({
		collectionNames: result.collectionNames,
		collections: new Map(result.collections.map((collection) => [collection.name, collection]))
	});
}

export function applyCollectionLifecycleResultToCache(result: Extract<CollectionLifecycleResult, { ok: true }>) {
	applyAuthoritativeCollectionStateToCache(result);
}
