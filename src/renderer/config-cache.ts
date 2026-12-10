import { useAtomRef } from '@effect/atom-react';
import { Effect } from 'effect';
import * as AtomRef from 'effect/reactivity/AtomRef';
import type { AppConfig } from 'model';
import { toEffectOperationError } from 'shared/effect-errors';
import { useCacheMutation } from './cache-mutation';
import { RendererElectron, runRenderer } from './runtime';

const configCacheRef = AtomRef.make<AppConfig | null | undefined>(undefined);
let configCacheGeneration = 0;

export function setConfigCacheData(config: AppConfig | null | undefined) {
	configCacheGeneration++;
	configCacheRef.set(config);
}

export function useConfigCacheValue() {
	return useAtomRef(configCacheRef);
}

export async function readConfigCache(): Promise<AppConfig | null> {
	while (true) {
		const cachedConfig = configCacheRef.value;
		if (cachedConfig !== undefined) return cachedConfig;
		const generation = configCacheGeneration;
		// oxlint-disable-next-line no-await-in-loop -- retry loop must re-check the cache generation after each read; parallelizing would race cache writers.
		const config = await runRenderer(readConfigEffect());
		if (generation === configCacheGeneration) {
			configCacheRef.set(config);
			return config;
		}
	}
}

const readConfigEffect = Effect.fnUntraced(function* (): Effect.fn.Return<AppConfig | null, unknown, RendererElectron> {
	const renderer = yield* RendererElectron;
	return yield* Effect.tryPromise({
		try: () => renderer.electron.readConfig(),
		catch: (error) => toEffectOperationError('read config', error)
	});
});

export const writeConfigEffect = Effect.fnUntraced(function* (
	nextConfig: AppConfig,
	baseConfig?: AppConfig
): Effect.fn.Return<AppConfig, unknown, RendererElectron> {
	const renderer = yield* RendererElectron;
	const persistedConfig = yield* Effect.tryPromise({
		try: () => (baseConfig ? renderer.electron.updateConfig(nextConfig, baseConfig) : renderer.electron.updateConfig(nextConfig)),
		catch: (error) => toEffectOperationError('write config', error)
	});
	if (!persistedConfig) {
		return yield* Effect.fail(toEffectOperationError('write config rejected', 'Config write was rejected'));
	}
	return persistedConfig;
});

function writeConfigMutationFn({ nextConfig, baseConfig }: { nextConfig: AppConfig; baseConfig: AppConfig }) {
	return runRenderer(writeConfigEffect(nextConfig, baseConfig));
}

export function useWriteConfigMutation() {
	return useCacheMutation(writeConfigMutationFn, (nextConfig) => {
		setConfigCacheData(nextConfig);
	});
}
