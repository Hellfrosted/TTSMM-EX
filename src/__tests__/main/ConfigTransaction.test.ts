import path from 'path';
import { describe, expect, it, vi } from 'vite-plus/test';
import { writeConfigFile } from '../../main/config-store';
import { runConfigTransaction } from '../../main/config-transaction';
import { registerCollectionHandlers } from '../../main/ipc/collection-handlers';
import { registerConfigHandlers } from '../../main/ipc/config-handlers';
import { createDefaultAppConfig } from '../../shared/app-config-defaults';
import { ValidChannel } from '../../shared/ipc';
import { createIpcHandlerHarness, createTempDir, writeTestCollection } from './test-utils';

describe('config transactions', () => {
	it('serializes operations on the same user data and continues after a failure', async () => {
		const directory = createTempDir('ttsmm-config-transaction-');
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const events: string[] = [];
		const first = runConfigTransaction(directory, async () => {
			events.push('first started');
			await gate;
			events.push('first failed');
			throw new Error('write failed');
		});
		const second = runConfigTransaction(directory, async () => {
			events.push('second started');
			return 'saved';
		});
		const rejection = expect(first).rejects.toThrow('write failed');
		await vi.waitFor(() => expect(events).toEqual(['first started']));
		release();
		await rejection;
		await expect(second).resolves.toBe('saved');
		expect(events).toEqual(['first started', 'first failed', 'second started']);
	});

	it('orders startup collection repair before a config read at the IPC boundary', async () => {
		const directory = createTempDir('ttsmm-config-transaction-ipc-');
		const provider = { getUserDataPath: () => directory };
		const { invoke } = createIpcHandlerHarness((ipcMain) => {
			registerConfigHandlers(ipcMain, false, provider);
			registerCollectionHandlers(ipcMain, provider);
		});
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const blocker = runConfigTransaction(directory, () => gate);
		const startup = invoke(ValidChannel.RESOLVE_STARTUP_COLLECTION, {
			config: createDefaultAppConfig('win32')
		});
		const read = invoke(ValidChannel.READ_CONFIG);
		release();
		await blocker;
		await expect(startup).resolves.toMatchObject({
			ok: true,
			config: { activeCollection: 'default' }
		});
		await expect(read).resolves.toMatchObject({ activeCollection: 'default' });
	});

	it('holds collection content saves behind lifecycle transactions', async () => {
		const directory = createTempDir('ttsmm-collection-transaction-ipc-');
		writeTestCollection(directory, { name: 'default', mods: [] });
		writeConfigFile(path.join(directory, 'config.json'), {
			...createDefaultAppConfig('win32'),
			activeCollection: 'default'
		});
		const { invoke } = createIpcHandlerHarness((ipcMain) => registerCollectionHandlers(ipcMain, { getUserDataPath: () => directory }));
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const blocker = runConfigTransaction(directory, () => gate);
		let settled = false;
		const save = invoke(ValidChannel.UPDATE_COLLECTION, {
			collectionName: 'default',
			mods: ['local:new']
		}).then((result) => {
			settled = true;
			return result;
		});
		await new Promise<void>((resolve) => setTimeout(resolve, 10));
		expect(settled).toBe(false);
		release();
		await blocker;
		await expect(save).resolves.toMatchObject({ ok: true, collection: { mods: ['local:new'] } });
	});

	it('holds collection reads behind lifecycle transactions', async () => {
		const directory = createTempDir('ttsmm-collection-read-transaction-');
		writeTestCollection(directory, { name: 'default', mods: ['local:old'] });
		const { invoke } = createIpcHandlerHarness((ipcMain) => registerCollectionHandlers(ipcMain, { getUserDataPath: () => directory }));
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const transaction = runConfigTransaction(directory, async () => {
			await gate;
			writeTestCollection(directory, { name: 'default', mods: ['local:new'] });
		});
		const read = invoke(ValidChannel.READ_COLLECTION, 'default');
		release();
		await transaction;
		await expect(read).resolves.toEqual({ name: 'default', mods: ['local:new'] });
	});

	it('rejects a queued save if the active selection changes first', async () => {
		const directory = createTempDir('ttsmm-collection-stale-save-');
		writeTestCollection(directory, { name: 'default', mods: ['local:old'] });
		const config = { ...createDefaultAppConfig('win32'), activeCollection: 'default' };
		writeConfigFile(path.join(directory, 'config.json'), config);
		const { invoke } = createIpcHandlerHarness((ipcMain) => registerCollectionHandlers(ipcMain, { getUserDataPath: () => directory }));
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const transaction = runConfigTransaction(directory, async () => {
			await gate;
			writeConfigFile(path.join(directory, 'config.json'), {
				...config,
				activeCollection: 'other'
			});
		});
		const save = invoke(ValidChannel.UPDATE_COLLECTION, {
			collectionName: 'default',
			mods: ['local:stale']
		});
		release();
		await transaction;
		await expect(save).resolves.toMatchObject({ ok: false, code: 'stale-active-collection' });
		await expect(invoke(ValidChannel.READ_COLLECTION, 'default')).resolves.toEqual({
			name: 'default',
			mods: ['local:old']
		});
	});
});
