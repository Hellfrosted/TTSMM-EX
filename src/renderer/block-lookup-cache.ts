import { Effect } from 'effect';
import * as AtomRef from 'effect/reactivity/AtomRef';
import type { BlockLookupBuildRequest, BlockLookupIndexStats, BlockLookupSearchRequest, BlockLookupSettings } from 'shared/block-lookup';
import { toEffectOperationError } from 'shared/effect-errors';
import type { ElectronApi } from 'shared/electron-api';
import { useCacheMutation } from './cache-mutation';
import { RendererElectron, runRenderer } from './runtime';

type BlockLookupBootstrapQueryData = readonly [BlockLookupSettings, BlockLookupIndexStats | null];
type BlockLookupSearchCacheData = Awaited<ReturnType<ElectronApi['searchBlockLookup']>>;

const blockLookupBootstrapCacheRef = AtomRef.make<BlockLookupBootstrapQueryData | undefined>(undefined);
const blockLookupSearchCacheRef = AtomRef.make<Map<string, BlockLookupSearchCacheData>>(new Map());
let bootstrapCacheGeneration = 0;
let searchCacheGeneration = 0;
const searchRequests = new Map<string, object>();

export function getBlockLookupBootstrapCacheData() {
	return blockLookupBootstrapCacheRef.value;
}

function setBlockLookupBootstrapCacheData(data: BlockLookupBootstrapQueryData | undefined) {
	bootstrapCacheGeneration++;
	blockLookupBootstrapCacheRef.set(data);
}

function setBlockLookupSearchCacheData(data: Map<string, BlockLookupSearchCacheData>) {
	searchCacheGeneration++;
	blockLookupSearchCacheRef.set(new Map(data));
}

const readBlockLookupBootstrapEffect = Effect.fnUntraced(function* (): Effect.fn.Return<
	BlockLookupBootstrapQueryData,
	unknown,
	RendererElectron
> {
	const renderer = yield* RendererElectron;
	const [settings, stats] = yield* Effect.all(
		[
			Effect.tryPromise({
				try: () => renderer.electron.readBlockLookupSettings(),
				catch: (error) => toEffectOperationError('read block lookup settings', error)
			}),
			Effect.tryPromise({
				try: () => renderer.electron.getBlockLookupStats(),
				catch: (error) => toEffectOperationError('read block lookup stats', error)
			})
		],
		{ concurrency: 2 }
	);
	return [settings, stats] as const;
});

function getBlockLookupSearchCacheKey(request: BlockLookupSearchRequest) {
	return JSON.stringify([request.query, request.limit ?? null]);
}

const searchBlockLookupEffect = Effect.fnUntraced(function* (
	request: BlockLookupSearchRequest
): Effect.fn.Return<Awaited<ReturnType<ElectronApi['searchBlockLookup']>>, unknown, RendererElectron> {
	const renderer = yield* RendererElectron;
	return yield* Effect.tryPromise({
		try: () => renderer.electron.searchBlockLookup(request),
		catch: (error) => toEffectOperationError('search block lookup', error)
	});
});

export async function fetchBlockLookupBootstrap() {
	while (true) {
		if (blockLookupBootstrapCacheRef.value !== undefined) {
			return blockLookupBootstrapCacheRef.value;
		}
		const generation = bootstrapCacheGeneration;
		// oxlint-disable-next-line no-await-in-loop -- retry loop must re-check the cache generation after each read; parallelizing would race cache writers.
		const data = await runRenderer(readBlockLookupBootstrapEffect());
		if (generation === bootstrapCacheGeneration) {
			blockLookupBootstrapCacheRef.set(data);
			return data;
		}
	}
}

export async function fetchBlockLookupSearch(request: BlockLookupSearchRequest) {
	const cacheKey = getBlockLookupSearchCacheKey(request);
	const cachedResult = blockLookupSearchCacheRef.value.get(cacheKey);
	if (cachedResult) {
		return cachedResult;
	}
	const generation = searchCacheGeneration;
	const requestToken = {};
	searchRequests.set(cacheKey, requestToken);
	try {
		const result = await runRenderer(searchBlockLookupEffect(request));
		if (generation === searchCacheGeneration && searchRequests.get(cacheKey) === requestToken) {
			blockLookupSearchCacheRef.set(new Map(blockLookupSearchCacheRef.value).set(cacheKey, result));
		}
		return result;
	} finally {
		if (searchRequests.get(cacheKey) === requestToken) searchRequests.delete(cacheKey);
	}
}

const buildBlockLookupIndexEffect = Effect.fnUntraced(function* (request: BlockLookupBuildRequest) {
	const renderer = yield* RendererElectron;
	return yield* Effect.tryPromise({
		try: () => renderer.electron.buildBlockLookupIndex(request),
		catch: (error) => toEffectOperationError('build block lookup index', error)
	});
});

function buildBlockLookupIndexMutationFn(request: BlockLookupBuildRequest) {
	return runRenderer(buildBlockLookupIndexEffect(request));
}

export function useBuildBlockLookupIndexMutation() {
	return useCacheMutation(buildBlockLookupIndexMutationFn, () => {
		setBlockLookupBootstrapCacheData(undefined);
		setBlockLookupSearchCacheData(new Map());
	});
}

export function setBlockLookupBootstrapQueryData(data: BlockLookupBootstrapQueryData) {
	setBlockLookupBootstrapCacheData(data);
}

export function invalidateBlockLookupSearchQueries() {
	setBlockLookupSearchCacheData(new Map());
	return Promise.resolve();
}
