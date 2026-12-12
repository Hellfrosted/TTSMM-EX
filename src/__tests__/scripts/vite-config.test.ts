// @vitest-environment node

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { createMainConfig, createPreloadConfig, createRendererConfig } from '../../../vite.config';
import vitestConfig from '../../../vitest.config';

const normalizePath = (value: unknown) => String(value).replaceAll('\\', '/');

type ExternalPredicate = (id: string) => boolean | null | void;
type ManualChunks = (
	id: string,
	meta: {
		getModuleIds: () => IterableIterator<string>;
		getModuleInfo: () => null;
	}
) => string | undefined;
type RolldownOptionsLike = {
	external?: unknown;
	output?:
		| {
				manualChunks?: unknown;
		  }
		| Array<{
				manualChunks?: unknown;
		  }>;
};

const manualChunkMeta = {
	getModuleIds: function* getModuleIds() {},
	getModuleInfo: () => null
};
type TsconfigPathsLike = {
	compilerOptions?: { paths?: Record<string, string[]> };
};
type FallowConfigLike = { entry?: string[]; paths?: unknown };

function readJsonFile(relativePath: 'tsconfig.base.json'): TsconfigPathsLike;
function readJsonFile(relativePath: '.fallowrc.json'): FallowConfigLike;
function readJsonFile(relativePath: string): unknown {
	const jsonc = fs.readFileSync(path.join(process.cwd(), relativePath), 'utf8').replace(/^\s*\/\/.*$/gm, '');
	return JSON.parse(jsonc);
}

function isExternalPredicate(value: unknown): value is ExternalPredicate {
	return typeof value === 'function';
}

function getExternalPredicate(rolldownOptions: RolldownOptionsLike | undefined) {
	const external = rolldownOptions?.external;
	if (!isExternalPredicate(external)) {
		throw new TypeError('Expected Vite config to expose a Rolldown external predicate.');
	}
	return external;
}

function isManualChunks(value: unknown): value is ManualChunks {
	return typeof value === 'function';
}

function getManualChunks(rolldownOptions: RolldownOptionsLike | undefined) {
	const output = rolldownOptions?.output;
	const manualChunks = Array.isArray(output) ? output[0]?.manualChunks : output?.manualChunks;
	if (!isManualChunks(manualChunks)) {
		throw new TypeError('Expected renderer config to expose a manualChunks function.');
	}
	return manualChunks;
}

function getViteAliasKeys(alias: unknown) {
	if (!Array.isArray(alias)) {
		throw new TypeError('Expected Vite config to expose an alias array.');
	}

	return alias
		.map((entry) => {
			const find: unknown = typeof entry === 'object' && entry !== null && 'find' in entry ? Reflect.get(entry, 'find') : undefined;
			if (!(find instanceof RegExp)) {
				throw new TypeError('Expected Vite alias entries to use RegExp find patterns.');
			}
			if (find.source === '^model$') {
				return 'model';
			}
			const prefixMatch = /^\^(.+)\\\/$/.exec(find.source);
			if (!prefixMatch) {
				throw new Error(`Unexpected Vite alias pattern: ${find.source}`);
			}
			return `${prefixMatch[1]}/*`;
		})
		.toSorted();
}

function getObjectAliasKeys(alias: unknown) {
	if (!alias || Array.isArray(alias) || typeof alias !== 'object') {
		throw new TypeError('Expected config to expose an alias object.');
	}

	return Object.keys(alias).toSorted();
}

function getVitestAliasKeys(alias: unknown) {
	return getObjectAliasKeys(alias)
		.map((key) => (['renderer', 'shared', 'util'].includes(key) ? `${key}/*` : key))
		.toSorted();
}

describe('vite config', () => {
	it('builds main and preload as CommonJS SSR entries for Electron', () => {
		const mainConfig = createMainConfig();
		const preloadConfig = createPreloadConfig();

		expect(mainConfig.build?.ssr).toBe(true);
		expect(preloadConfig.build?.ssr).toBe(true);
		expect(mainConfig.build?.target).toBe('node20');
		expect(preloadConfig.build?.target).toBe('node20');
		expect(normalizePath(mainConfig.build?.outDir)).toBe('release/app/dist/main');
		expect(normalizePath(preloadConfig.build?.outDir)).toBe('release/app/dist/preload');
		const mainInput = mainConfig.build?.rolldownOptions?.input;
		const preloadInput = preloadConfig.build?.rolldownOptions?.input;
		if (!mainInput || typeof mainInput !== 'object' || Array.isArray(mainInput)) {
			throw new TypeError('Expected main config rolldown input to be an entry record.');
		}
		if (!preloadInput || typeof preloadInput !== 'object' || Array.isArray(preloadInput)) {
			throw new TypeError('Expected preload config rolldown input to be an entry record.');
		}
		expect(normalizePath(mainInput?.main)).toContain('/src/main/main.ts');
		expect(normalizePath(preloadInput?.preload)).toContain('/src/main/preload.ts');
		expect(mainConfig.build?.rolldownOptions?.output).toMatchObject({
			format: 'cjs',
			entryFileNames: '[name].js'
		});
		expect(preloadConfig.build?.rolldownOptions?.output).toMatchObject({
			format: 'cjs',
			entryFileNames: '[name].js'
		});
	});

	it('externalizes Electron, Node builtins, and release app dependencies from main bundles', () => {
		const mainExternal = getExternalPredicate(createMainConfig().build?.rolldownOptions);
		const preloadExternal = getExternalPredicate(createPreloadConfig().build?.rolldownOptions);

		for (const isExternal of [mainExternal, preloadExternal]) {
			expect(isExternal('electron')).toBe(true);
			expect(isExternal('fs')).toBe(true);
			expect(isExternal('node:path')).toBe(true);
			expect(isExternal('ps-list')).toBe(true);
			expect(isExternal('greenworks')).toBe(true);
			expect(isExternal('effect')).toBe(true);
		}
	});

	it('keeps renderer output and vendor chunks stable', () => {
		const rendererConfig = createRendererConfig(false);
		const manualChunks = getManualChunks(rendererConfig.build?.rolldownOptions);

		expect(normalizePath(rendererConfig.root)).toContain('/src/renderer');
		expect(rendererConfig.server).toMatchObject({
			port: 1212,
			strictPort: true
		});
		expect(rendererConfig.build?.modulePreload).toBe(false);
		expect(normalizePath(rendererConfig.build?.outDir)).toContain('/release/app/dist/renderer');
		expect(normalizePath(rendererConfig.build?.rolldownOptions?.input)).toContain('/src/renderer/index.html');
		const reactChunk = manualChunks('/repo/node_modules/react/index.js', manualChunkMeta);
		const routerChunk = manualChunks('/repo/node_modules/react-router-dom/dist/index.js', manualChunkMeta);
		const dataChunk = manualChunks('/repo/node_modules/effect/dist/esm/index.js', manualChunkMeta);

		expect(reactChunk).toBeDefined();
		expect(routerChunk).toBe(reactChunk);
		expect(dataChunk).toBeDefined();
		expect(dataChunk).not.toBe(reactChunk);
		expect(manualChunks('/repo/src/renderer/App.tsx', manualChunkMeta)).toBeUndefined();
	});

	it('keeps path aliases aligned across TypeScript, Vite, Vitest, and Fallow', () => {
		const tsconfig = readJsonFile('tsconfig.base.json');
		const fallow = readJsonFile('.fallowrc.json');
		const importedVitestConfig = vitestConfig as {
			resolve?: { alias?: unknown };
		};

		const tsconfigAliasKeys = Object.keys(tsconfig.compilerOptions?.paths ?? {}).toSorted();
		expect(getViteAliasKeys(createRendererConfig(false).resolve?.alias)).toEqual(tsconfigAliasKeys);
		// Vitest aliases use bare directory keys (no `model/*` deep alias); every other key must match tsconfig.
		expect(getVitestAliasKeys(importedVitestConfig.resolve?.alias)).toEqual(tsconfigAliasKeys.filter((key) => key !== 'model/*'));
		// Fallow inherits tsconfig paths unless it declares its own, which must then match.
		expect(fallow.paths === undefined ? tsconfigAliasKeys : Object.keys(fallow.paths).toSorted()).toEqual(tsconfigAliasKeys);
	});
});
