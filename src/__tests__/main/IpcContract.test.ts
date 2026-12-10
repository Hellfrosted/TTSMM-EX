import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { registerBlockLookupHandlers } from '../../main/ipc/block-lookup-handlers';
import { registerCollectionHandlers } from '../../main/ipc/collection-handlers';
import { registerConfigHandlers } from '../../main/ipc/config-handlers';
import { registerGameHandlers } from '../../main/ipc/game-handlers';
import { registerModHandlers } from '../../main/ipc/mod-handlers';
import { registerPopulationPoolHandlers } from '../../main/ipc/population-pool-handlers';
import { ValidChannel } from '../../shared/ipc';
import { ipcInvokeChannels, ipcSendChannels, ipcSubscriptionChannels } from '../../shared/ipc-contract';
import { createTempDir } from './test-utils';

const HARNESS_HANDLER_NAMES = [
	'registerBlockLookupHandlers',
	'registerCollectionHandlers',
	'registerConfigHandlers',
	'registerGameHandlers',
	'registerModHandlers',
	'registerPopulationPoolHandlers'
] as const;

type CapturedIpcCallback = (event: unknown, ...args: unknown[]) => unknown;

const repoRoot = path.resolve(__dirname, '../../..');
const sourceExtensionSet = new Set(['.ts', '.tsx']);

function readRepoFile(...segments: string[]) {
	return fs.readFileSync(path.join(repoRoot, ...segments), 'utf8');
}

function listSourceFiles(directoryPath: string): string[] {
	const entries = fs.readdirSync(directoryPath, { withFileTypes: true });
	const files: string[] = [];

	for (const entry of entries) {
		const entryPath = path.join(directoryPath, entry.name);
		if (entry.isDirectory()) {
			files.push(...listSourceFiles(entryPath));
			continue;
		}
		if (entry.isFile() && sourceExtensionSet.has(path.extname(entry.name))) {
			files.push(entryPath);
		}
	}

	return files;
}

function readSourceTree(directoryPath: string) {
	return listSourceFiles(directoryPath)
		.map((filePath) => fs.readFileSync(filePath, 'utf8'))
		.join('\n');
}

function intersection(first: string[], second: string[]) {
	const secondSet = new Set(second);
	return first.filter((value) => secondSet.has(value));
}

function registerAllMainHandlers() {
	const handlers = new Map<string, CapturedIpcCallback>();
	const listeners = new Map<string, CapturedIpcCallback>();
	const ipcMain = {
		handle: (channel: string, handler: CapturedIpcCallback) => {
			handlers.set(channel, handler);
		},
		on: (channel: string, listener: CapturedIpcCallback) => {
			listeners.set(channel, listener);
		}
	};
	const userDataPathProvider = { getUserDataPath: () => createTempDir('ttsmm-ipc-contract-') };
	const mainWindowProvider = { getWebContents: () => null };
	const steamStatus = { inited: true, readiness: { kind: 'ready', retryable: false } } as const;

	registerConfigHandlers(ipcMain as never, true, userDataPathProvider);
	registerBlockLookupHandlers(ipcMain as never, userDataPathProvider);
	registerPopulationPoolHandlers(ipcMain as never, userDataPathProvider);
	registerCollectionHandlers(ipcMain as never, userDataPathProvider);
	registerGameHandlers(ipcMain as never);
	registerModHandlers(
		ipcMain as never,
		mainWindowProvider as never,
		() => steamStatus,
		() => steamStatus
	);

	return {
		handlers,
		listeners,
		handledChannels: new Set(handlers.keys()),
		listenerChannels: new Set(listeners.keys())
	};
}

describe('ipc contract', () => {
	it('registers every request and send-only contract channel in the main process', () => {
		const { handledChannels, listenerChannels } = registerAllMainHandlers();

		expect(Object.values(ipcInvokeChannels).sort()).toEqual(Array.from(handledChannels).sort());
		expect(Object.values(ipcSendChannels).sort()).toEqual(Array.from(listenerChannels).sort());
	});

	it('exhausts ValidChannel across the invoke, send, and subscription maps without duplicates', () => {
		const contractMaps = [ipcInvokeChannels, ipcSendChannels, ipcSubscriptionChannels];
		const union = contractMaps.flatMap((contractMap) => Object.values(contractMap));

		expect(new Set(union).size).toBe(union.length);
		expect([...union].sort()).toEqual(Object.values(ValidChannel).sort());
	});

	it('keeps the invoke, send, and subscription maps pairwise disjoint in keys and values', () => {
		const contractMaps = [ipcInvokeChannels, ipcSendChannels, ipcSubscriptionChannels];

		for (let firstIndex = 0; firstIndex < contractMaps.length; firstIndex++) {
			for (let secondIndex = firstIndex + 1; secondIndex < contractMaps.length; secondIndex++) {
				const firstMap = contractMaps[firstIndex];
				const secondMap = contractMaps[secondIndex];
				expect(intersection(Object.keys(firstMap), Object.keys(secondMap))).toEqual([]);
				expect(intersection(Object.values(firstMap), Object.values(secondMap))).toEqual([]);
			}
		}
	});

	it('keeps subscription channels disjoint from handled and listener channels', () => {
		const { handlers, listeners } = registerAllMainHandlers();
		const subscriptionChannels = Object.values(ipcSubscriptionChannels);

		expect(subscriptionChannels.filter((channel) => handlers.has(channel))).toEqual([]);
		expect(subscriptionChannels.filter((channel) => listeners.has(channel))).toEqual([]);
	});

	it('rejects an unexpected sender for every captured invoke handler', async () => {
		const { handlers } = registerAllMainHandlers();

		expect(handlers.size).toBe(Object.values(ipcInvokeChannels).length);
		for (const [channel, handler] of handlers) {
			await expect(handler({ senderFrame: { url: 'https://example.com/index.html' } }) as Promise<unknown>).rejects.toThrow(
				`Rejected IPC sender for ${channel}`
			);
		}
	});

	it('matches the production handler wiring in main.ts', () => {
		const mainSource = readRepoFile('src', 'main', 'main.ts');
		const productionHandlerNames = Array.from(mainSource.matchAll(/^\s*(register\w+Handlers)\(/gm), (match) => match[1]);

		expect([...productionHandlerNames].sort()).toEqual([...HARNESS_HANDLER_NAMES].sort());
	});

	it('has a main-process producer for every subscription channel', () => {
		const mainSources = readSourceTree(path.join(repoRoot, 'src', 'main'));

		for (const channel of Object.values(ipcSubscriptionChannels)) {
			const key = Object.entries(ValidChannel).find(([, value]) => value === channel)?.[0];
			expect(key).toBeDefined();
			expect(mainSources).toMatch(new RegExp(`\\.send(?:\\?\\.)?\\(\\s*ValidChannel\\.${key}\\b`));
		}
	});

	it('allows window.electron access in the renderer only from Api.ts and runtime.ts', () => {
		const rendererRoot = path.join(repoRoot, 'src', 'renderer');
		const allowedFiles = new Set(['Api.ts', 'runtime.ts']);
		const violations: string[] = [];

		for (const filePath of listSourceFiles(rendererRoot)) {
			const relativePath = path.relative(rendererRoot, filePath).split(path.sep).join('/');
			if (allowedFiles.has(relativePath)) {
				continue;
			}
			if (/\bwindow\.electron\b/.test(fs.readFileSync(filePath, 'utf8'))) {
				violations.push(relativePath);
			}
		}

		expect(violations.sort()).toEqual([]);
	});

	it('references every send and subscription channel key in preload', () => {
		const preloadSource = readRepoFile('src', 'main', 'preload.ts');

		for (const key of Object.keys(ipcSendChannels)) {
			expect(preloadSource).toContain(`ipcSendChannels.${key}`);
		}
		for (const key of Object.keys(ipcSubscriptionChannels)) {
			expect(preloadSource).toContain(`ipcSubscriptionChannels.${key}`);
		}
	});
});
