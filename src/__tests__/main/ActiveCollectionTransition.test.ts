import { Effect } from 'effect';
import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	createActiveCollectionTransition,
	deleteActiveCollectionTransition,
	renameActiveCollectionTransition,
	resolveStartupActiveCollectionTransition,
	switchActiveCollectionTransition
} from '../../main/active-collection-transition';
import { readCollectionFile } from '../../main/collection-store';
import { readConfigFile } from '../../main/config-store';
import { createTempDir, createTestAppConfig, writeTestCollection } from './test-utils';

describe('active collection transition', () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = createTempDir('ttsmm-active-collection-transition-test-');
	});

	it('does not overwrite the default collection when listing fails', () => {
		writeTestCollection(tempDir, { name: 'default', mods: ['local:keep'] });
		const listing = vi.spyOn(fs, 'readdirSync').mockImplementation(() => {
			throw new Error('listing failed');
		});
		try {
			const result = Effect.runSync(resolveStartupActiveCollectionTransition(tempDir, { config: createTestAppConfig() }));
			expect(result).toMatchObject({ ok: false, code: 'collection-read-failed' });
		} finally {
			listing.mockRestore();
		}
		expect(readCollectionFile(tempDir, 'default')).toEqual({ name: 'default', mods: ['local:keep'] });
	});

	it('rolls back a created collection when activation config persistence fails', () => {
		fs.mkdirSync(path.join(tempDir, 'config.json'), { recursive: true });

		const result = Effect.runSync(
			createActiveCollectionTransition(tempDir, {
				config: createTestAppConfig(),
				collection: { name: 'fresh', mods: [] }
			})
		);

		expect(result).toMatchObject({
			ok: false,
			code: 'config-write-failed'
		});
		expect(readCollectionFile(tempDir, 'fresh')).toBeNull();
		const configPath = path.join(tempDir, 'config.json');
		expect(fs.statSync(configPath).isDirectory()).toBe(true);
	});

	it('reports rollback-failed when compensation for a created collection fails', () => {
		fs.mkdirSync(path.join(tempDir, 'config.json'), { recursive: true });
		const freshCollectionPath = path.join(tempDir, 'collections', 'fresh.json');
		const originalUnlinkSync = fs.unlinkSync;
		const spy = vi.spyOn(fs, 'unlinkSync').mockImplementation(((...args) => {
			if (String(args[0]).endsWith(path.join('collections', 'fresh.json'))) {
				throw new Error('unlink denied');
			}
			return (originalUnlinkSync as (...unlinkArgs: unknown[]) => unknown)(...args);
		}) as typeof fs.unlinkSync);
		try {
			const result = Effect.runSync(
				createActiveCollectionTransition(tempDir, {
					config: createTestAppConfig(),
					collection: { name: 'fresh', mods: [] }
				})
			);

			expect(result).toMatchObject({
				ok: false,
				code: 'rollback-failed',
				message: 'Created collection fresh but failed to activate it'
			});
			expect(fs.existsSync(freshCollectionPath)).toBe(true);
		} finally {
			spy.mockRestore();
		}
	});

	it('switches active collections after saving dirty edits', () => {
		writeTestCollection(tempDir, { name: 'default', mods: ['local:old'] });
		writeTestCollection(tempDir, { name: 'alt', mods: ['local:alt'] });

		const result = Effect.runSync(
			switchActiveCollectionTransition(tempDir, {
				config: createTestAppConfig({ activeCollection: 'default' }),
				dirtyCollection: { name: 'default', mods: ['local:dirty'] },
				name: 'alt'
			})
		);

		expect(result.ok).toBe(true);
		expect(readCollectionFile(tempDir, 'default')).toEqual({ name: 'default', mods: ['local:dirty'] });
		if (result.ok) {
			expect(result.activeCollection).toEqual({ name: 'alt', mods: ['local:alt'] });
			expect(result.config.activeCollection).toBe('alt');
		}
	});

	it('does not change the active selection when the final collection read fails', () => {
		writeTestCollection(tempDir, { name: 'alt', mods: [] });
		const configPath = path.join(tempDir, 'config.json');
		fs.writeFileSync(configPath, 'original');
		const spy = vi.spyOn(fs, 'readdirSync').mockImplementation(() => {
			throw new Error('access denied');
		});
		try {
			const result = Effect.runSync(
				switchActiveCollectionTransition(tempDir, { config: createTestAppConfig({ activeCollection: 'default' }), name: 'alt' })
			);
			expect(result).toMatchObject({ ok: false, code: 'collection-read-failed', message: 'Failed to read saved collections' });
			expect(fs.readFileSync(configPath, 'utf8')).toBe('original');
		} finally {
			spy.mockRestore();
		}
	});

	it('rolls back a new collection when the final collection read fails', () => {
		const originalReaddir = fs.readdirSync;
		let calls = 0;
		const spy = vi.spyOn(fs, 'readdirSync').mockImplementation(((...args) => {
			if (++calls > 1) throw new Error('access denied');
			return originalReaddir(...(args as Parameters<typeof fs.readdirSync>));
		}) as typeof fs.readdirSync);
		try {
			const result = Effect.runSync(
				createActiveCollectionTransition(tempDir, { config: createTestAppConfig(), collection: { name: 'fresh', mods: [] } })
			);
			expect(result).toMatchObject({ ok: false, code: 'collection-read-failed' });
			expect(fs.existsSync(path.join(tempDir, 'collections', 'fresh.json'))).toBe(false);
		} finally {
			spy.mockRestore();
		}
	});

	it('rejects a switch to a missing collection target', () => {
		const result = Effect.runSync(
			switchActiveCollectionTransition(tempDir, {
				config: createTestAppConfig({ activeCollection: 'default' }),
				name: 'missing'
			})
		);

		expect(result).toMatchObject({
			ok: false,
			code: 'missing-target-collection'
		});
	});

	it('renames and activates an active collection with rollback on activation failure', () => {
		const activeCollection = { name: 'default', mods: ['local:old'] };
		writeTestCollection(tempDir, activeCollection);

		const result = Effect.runSync(
			renameActiveCollectionTransition(tempDir, {
				config: createTestAppConfig(),
				activeCollection,
				name: 'renamed'
			})
		);

		expect(result.ok).toBe(true);
		expect(readCollectionFile(tempDir, 'default')).toBeNull();
		expect(readCollectionFile(tempDir, 'renamed')).toEqual({ name: 'renamed', mods: ['local:old'] });
		if (result.ok) {
			expect(result.config.activeCollection).toBe('renamed');
		}

		fs.rmSync(path.join(tempDir, 'config.json'), { force: true });
		fs.mkdirSync(path.join(tempDir, 'config.json'), { recursive: true });
		const rollbackResult = Effect.runSync(
			renameActiveCollectionTransition(tempDir, {
				config: createTestAppConfig({ activeCollection: 'renamed' }),
				activeCollection: { name: 'renamed', mods: ['local:old'] },
				name: 'rolled-back'
			})
		);

		expect(rollbackResult).toMatchObject({
			ok: false,
			code: 'config-write-failed'
		});
		expect(readCollectionFile(tempDir, 'renamed')).toEqual({ name: 'renamed', mods: ['local:old'] });
		expect(readCollectionFile(tempDir, 'rolled-back')).toBeNull();
		const configPath = path.join(tempDir, 'config.json');
		expect(fs.statSync(configPath).isDirectory()).toBe(true);
	});

	it('deletes an active collection and activates the replacement or fallback', () => {
		const activeCollection = { name: 'default', mods: [] };
		writeTestCollection(tempDir, activeCollection);
		writeTestCollection(tempDir, { name: 'archived', mods: ['local:a'] });

		const result = Effect.runSync(
			deleteActiveCollectionTransition(tempDir, {
				config: createTestAppConfig({ activeCollection: 'default' }),
				activeCollection
			})
		);

		expect(result.ok).toBe(true);
		expect(readCollectionFile(tempDir, 'default')).toBeNull();
		if (result.ok) {
			expect(result.activeCollection).toEqual({ name: 'archived', mods: ['local:a'] });
		}

		const fallbackResult = Effect.runSync(
			deleteActiveCollectionTransition(tempDir, {
				config: createTestAppConfig({ activeCollection: 'archived' }),
				activeCollection: { name: 'archived', mods: ['local:a'] }
			})
		);

		expect(fallbackResult.ok).toBe(true);
		expect(readCollectionFile(tempDir, 'archived')).toBeNull();
		expect(readCollectionFile(tempDir, 'default')).toEqual({ name: 'default', mods: [] });
	});

	it('restores a deleted active collection when replacement selection fails', () => {
		const activeCollection = { name: 'default', mods: ['local:active'] };
		writeTestCollection(tempDir, activeCollection);
		fs.writeFileSync(path.join(tempDir, 'collections', 'broken.json'), '{', 'utf8');

		const result = Effect.runSync(
			deleteActiveCollectionTransition(tempDir, {
				config: createTestAppConfig({ activeCollection: 'default' }),
				activeCollection
			})
		);

		expect(result).toMatchObject({
			ok: false,
			code: 'missing-target-collection'
		});
		expect(readCollectionFile(tempDir, 'default')).toEqual(activeCollection);
	});

	it('restores a deleted active collection when fallback creation fails', () => {
		const activeCollection = { name: 'active', mods: ['local:active'] };
		writeTestCollection(tempDir, activeCollection);
		fs.mkdirSync(path.join(tempDir, 'collections', 'default.json'), { recursive: true });

		const result = Effect.runSync(
			deleteActiveCollectionTransition(tempDir, {
				config: createTestAppConfig({ activeCollection: 'active' }),
				activeCollection
			})
		);

		expect(result).toMatchObject({
			ok: false,
			code: 'collection-write-failed'
		});
		expect(readCollectionFile(tempDir, 'active')).toEqual(activeCollection);
		expect(fs.statSync(path.join(tempDir, 'collections', 'default.json')).isDirectory()).toBe(true);
	});

	it('resolves startup repair through the active collection transition', () => {
		writeTestCollection(tempDir, { name: 'zeta', mods: [] });
		writeTestCollection(tempDir, { name: 'alpha', mods: ['local:a'] });

		const result = Effect.runSync(
			resolveStartupActiveCollectionTransition(tempDir, {
				config: createTestAppConfig({ activeCollection: 'missing' })
			})
		);

		expect(result.ok).toBe(true);
		if (!result.ok) {
			return;
		}
		expect(result.activeCollection).toEqual({ name: 'alpha', mods: ['local:a'] });
		expect(result.collectionNames).toEqual(['alpha', 'zeta']);
		expect(result.config.activeCollection).toBe('alpha');
		expect(readConfigFile(path.join(tempDir, 'config.json'), true)?.activeCollection).toBe('alpha');
	});
});
