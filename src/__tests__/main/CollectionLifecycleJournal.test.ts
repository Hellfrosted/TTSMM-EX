import { Effect } from 'effect';
import fc from 'fast-check';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	beginCollectionLifecycleJournal,
	clearCollectionLifecycleJournal,
	recoverCollectionLifecycleJournal
} from '../../main/collection-lifecycle-journal';
import { type CollectionLifecycleCommand, runCollectionLifecycle } from '../../main/collection-lifecycle-service';
import { readConfigFile, writeConfigFile } from '../../main/config-store';
import { runConfigTransaction } from '../../main/config-transaction';
import { createTestAppConfig, writeTestCollection } from './test-utils';

describe('collection lifecycle journal', () => {
	let root: string;
	let directory: string;
	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), 'collection-journal-'));
		directory = path.join(root, 'collections');
		fs.mkdirSync(directory);
		fs.writeFileSync(path.join(root, 'config.json'), '{"activeCollection":"old"}');
		fs.writeFileSync(path.join(directory, 'old.json'), '{"mods":["original"]}');
	});
	afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

	it('rolls back an interrupted rename before the next config transaction', async () => {
		beginCollectionLifecycleJournal(root, ['old', 'new', 'default']);
		fs.writeFileSync(path.join(directory, 'new.json'), '{"mods":["draft"]}');
		fs.unlinkSync(path.join(directory, 'old.json'));
		fs.writeFileSync(path.join(root, 'config.json'), '{"activeCollection":"new"}');
		await runConfigTransaction(root, async () => {
			expect(fs.readFileSync(path.join(directory, 'old.json'), 'utf8')).toBe('{"mods":["original"]}');
			expect(fs.existsSync(path.join(directory, 'new.json'))).toBe(false);
			expect(fs.readFileSync(path.join(root, 'config.json'), 'utf8')).toBe('{"activeCollection":"old"}');
		});
		expect(fs.existsSync(path.join(root, 'collection-lifecycle-journal.json'))).toBe(false);
	});

	it('preserves the journal and refuses writes when its contents are invalid', async () => {
		const journal = path.join(root, 'collection-lifecycle-journal.json');
		fs.writeFileSync(journal, JSON.stringify({ version: 1, names: ['old'], files: { '../outside.json': 'bad' }, config: null }));
		const operation = vi.fn(async () => undefined);
		await expect(runConfigTransaction(root, operation)).rejects.toThrow('Invalid collection lifecycle journal');
		expect(operation).not.toHaveBeenCalled();
		expect(fs.existsSync(journal)).toBe(true);
	});

	it('can recover again after an interrupted recovery', () => {
		beginCollectionLifecycleJournal(root, ['old', 'default']);
		fs.unlinkSync(path.join(directory, 'old.json'));
		fs.writeFileSync(path.join(directory, 'default.json'), '{"mods":[]}');
		const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
			throw new Error('disk failure');
		});
		expect(() => recoverCollectionLifecycleJournal(root)).toThrow();
		rename.mockRestore();
		recoverCollectionLifecycleJournal(root);
		expect(fs.readFileSync(path.join(directory, 'old.json'), 'utf8')).toBe('{"mods":["original"]}');
		expect(fs.existsSync(path.join(directory, 'default.json'))).toBe(false);
	});

	// Replay: pinned seed 20261209; a failure reports its path — rerun fc.assert(..., { seed: 20261209, path }) to replay it.
	// Shrunk histories come from fc.commands; the failure output's replayPath also reproduces the shrunk sequence.
	it('crash-interleaved lifecycle histories never leave a torn state', () => {
		type ModelFile = { name: string; mods: string[] };
		type RawSnapshot = { config: string | null; files: Map<string, string> };
		type PendingSnapshot = {
			files: Map<string, ModelFile>;
			active: string;
			snapshotRaw: RawSnapshot;
			countsAsStarted: boolean;
		};
		interface JournalModel {
			files: Map<string, ModelFile>;
			active: string;
			pending: PendingSnapshot | null;
			begun: number;
			cleared: number;
			recovered: number;
			started: number;
			committed: number;
			rolledBack: number;
		}
		interface RealSystem {
			root: string;
		}
		type LifecycleSpec =
			| { kind: 'create'; name: string; mods: string[]; dirtyMods: string[] | undefined }
			| { kind: 'duplicate'; name: string; dirtyMods: string[] | undefined }
			| { kind: 'rename'; name: string; dirtyMods: string[] | undefined }
			| { kind: 'delete'; dirtyMods: string[] | undefined }
			| { kind: 'switch'; name: string; dirtyMods: string[] | undefined };
		interface FaultSpec {
			kind: 'renameSync' | 'unlinkSync';
			after: number;
			when: 'before' | 'after';
		}
		interface EnvelopeProbe {
			stage: 'init' | 'begun' | 'lifecycle';
		}

		const lower = (name: string) => name.toLowerCase();
		const journalFile = (root: string) => path.join(root, 'collection-lifecycle-journal.json');
		const collectionsDir = (root: string) => path.join(root, 'collections');
		const cloneFiles = (files: Map<string, ModelFile>) =>
			new Map([...files].map(([key, file]) => [key, { name: file.name, mods: [...file.mods] }]));
		const sortedEntries = (files: Map<string, ModelFile>) =>
			[...files.entries()]
				.map(([key, file]) => ({ key, name: file.name, mods: [...file.mods] }))
				.sort((left, right) => left.key.localeCompare(right.key));
		const sortedRawEntries = (files: Map<string, string>) => [...files.entries()].sort((left, right) => left[0].localeCompare(right[0]));

		function captureRaw(root: string): RawSnapshot {
			const directory = collectionsDir(root);
			const files = new Map<string, string>();
			if (fs.existsSync(directory)) {
				const names = fs
					.readdirSync(directory, { withFileTypes: true })
					.filter((entry) => entry.isFile() && path.parse(entry.name).ext.toLowerCase() === '.json')
					.map((entry) => entry.name)
					.sort((left, right) => left.localeCompare(right));
				for (const name of names) files.set(name, fs.readFileSync(path.join(directory, name), 'utf8'));
			}
			const configPath = path.join(root, 'config.json');
			return { config: fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : null, files };
		}

		function assertRawMatches(root: string, expected: RawSnapshot): void {
			const actual = captureRaw(root);
			expect(actual.config).toBe(expected.config);
			expect(sortedRawEntries(actual.files)).toEqual(sortedRawEntries(expected.files));
		}

		function assertPendingJournalIntegrity(m: JournalModel, r: RealSystem): void {
			if (!m.pending) {
				return;
			}
			const journal = JSON.parse(fs.readFileSync(journalFile(r.root), 'utf8')) as {
				files: Record<string, string>;
				config: string | null;
			};
			expect(journal.config).toBe(m.pending.snapshotRaw.config);
			for (const [name, contents] of Object.entries(journal.files)) {
				expect(m.pending.snapshotRaw.files.get(name)).toBe(contents);
			}
		}

		function readActualCollectionFiles(r: RealSystem): { actual: Map<string, ModelFile>; tmpOrphans: string[] } {
			const directory = collectionsDir(r.root);
			const actual = new Map<string, ModelFile>();
			const tmpOrphans: string[] = [];
			for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
				if (!entry.isFile()) continue;
				if (entry.name.endsWith('.tmp')) tmpOrphans.push(entry.name);
				if (path.parse(entry.name).ext.toLowerCase() !== '.json') continue;
				const parsed = JSON.parse(fs.readFileSync(path.join(directory, entry.name), 'utf8')) as { mods: string[] };
				expect(Object.keys(parsed)).toEqual(['mods']);
				actual.set(lower(path.parse(entry.name).name), { name: path.parse(entry.name).name, mods: [...parsed.mods] });
			}
			return { actual, tmpOrphans };
		}

		function assertInvariants(m: JournalModel, r: RealSystem): void {
			expect(fs.existsSync(journalFile(r.root))).toBe(m.pending !== null);
			expect(m.begun).toBe(m.cleared + m.recovered + (m.pending ? 1 : 0));
			expect(m.started).toBe(m.committed + m.rolledBack + (m.pending ? 1 : 0));
			if (m.pending) {
				assertPendingJournalIntegrity(m, r);
				return;
			}
			const { actual, tmpOrphans } = readActualCollectionFiles(r);
			expect(sortedEntries(actual)).toEqual(sortedEntries(m.files));
			expect(readConfigFile(path.join(r.root, 'config.json'), false)?.activeCollection).toBe(m.active);
			expect(actual.has(lower(m.active))).toBe(true);
			expect(tmpOrphans).toEqual([]);
		}

		function recoverPending(m: JournalModel, r: RealSystem): void {
			if (!m.pending) return;
			const pending = m.pending;
			recoverCollectionLifecycleJournal(r.root);
			m.recovered += 1;
			if (pending.countsAsStarted) m.rolledBack += 1;
			m.pending = null;
			assertRawMatches(r.root, pending.snapshotRaw);
			expect(sortedEntries(m.files)).toEqual(sortedEntries(pending.files));
			expect(m.active).toBe(pending.active);
			assertInvariants(m, r);
		}

		// Committed semantics are derived from the contract only (active-collection-persistence.ts:68,86-109):
		// create/duplicate copy dirty-or-stored mods, rename moves the active file (case-only included),
		// switch changes only the active name, delete picks the min remaining name by localeCompare else default{[]}.
		type ExpectedOutcome = { success: boolean; files: Map<string, ModelFile>; active: string };

		interface ExpectedContext {
			active: string;
			activeFile: ModelFile | undefined;
			applyDirty: () => void;
			fail: () => ExpectedOutcome;
			files: Map<string, ModelFile>;
			succeed: (active: string) => ExpectedOutcome;
		}

		const expectedForCreate = (ctx: ExpectedContext, spec: Extract<LifecycleSpec, { kind: 'create' }>): ExpectedOutcome => {
			if (ctx.files.has(lower(spec.name))) return ctx.fail();
			ctx.applyDirty();
			ctx.files.set(lower(spec.name), { name: spec.name, mods: [...spec.mods] });
			return ctx.succeed(spec.name);
		};

		const expectedForDuplicate = (ctx: ExpectedContext, spec: Extract<LifecycleSpec, { kind: 'duplicate' }>): ExpectedOutcome => {
			if (ctx.files.has(lower(spec.name))) return ctx.fail();
			const sourceMods = spec.dirtyMods !== undefined ? [...spec.dirtyMods] : [...(ctx.activeFile?.mods ?? [])];
			ctx.applyDirty();
			ctx.files.set(lower(spec.name), { name: spec.name, mods: sourceMods });
			return ctx.succeed(spec.name);
		};

		const expectedForRename = (ctx: ExpectedContext, spec: Extract<LifecycleSpec, { kind: 'rename' }>): ExpectedOutcome => {
			if (ctx.files.has(lower(spec.name)) && lower(spec.name) !== lower(ctx.active)) return ctx.fail();
			const sourceMods = spec.dirtyMods !== undefined ? [...spec.dirtyMods] : [...(ctx.activeFile?.mods ?? [])];
			ctx.files.delete(lower(ctx.active));
			ctx.files.set(lower(spec.name), { name: spec.name, mods: sourceMods });
			return ctx.succeed(spec.name);
		};

		const expectedForSwitch = (ctx: ExpectedContext, spec: Extract<LifecycleSpec, { kind: 'switch' }>): ExpectedOutcome => {
			if (!ctx.files.has(lower(spec.name))) return ctx.fail();
			ctx.applyDirty();
			return ctx.succeed(spec.name);
		};

		const expectedForDelete = (ctx: ExpectedContext): ExpectedOutcome => {
			ctx.files.delete(lower(ctx.active));
			if (ctx.files.size === 0) {
				ctx.files.set('default', { name: 'default', mods: [] });
				return ctx.succeed('default');
			}
			const replacement = [...ctx.files.values()]
				.map((file) => file.name)
				.reduce((left, right) => (left.localeCompare(right) <= 0 ? left : right));
			return ctx.succeed(replacement);
		};

		function computeExpected(m: JournalModel, spec: LifecycleSpec): ExpectedOutcome {
			const files = cloneFiles(m.files);
			const activeFile = files.get(lower(m.active));
			expect(activeFile).toBeDefined();
			const ctx: ExpectedContext = {
				active: m.active,
				activeFile,
				applyDirty: () => {
					if (spec.dirtyMods !== undefined) files.set(lower(m.active), { name: m.active, mods: [...spec.dirtyMods] });
				},
				fail: () => ({ success: false, files, active: m.active }),
				files,
				succeed: (active) => ({ success: true, files, active })
			};
			switch (spec.kind) {
				case 'create':
					return expectedForCreate(ctx, spec);
				case 'duplicate':
					return expectedForDuplicate(ctx, spec);
				case 'rename':
					return expectedForRename(ctx, spec);
				case 'switch':
					return expectedForSwitch(ctx, spec);
				case 'delete':
					return expectedForDelete(ctx);
			}
		}

		// Sync replica of the handler envelope in collection-handlers.ts:65-83, mirrored line for line:
		// begin outside try; runSync(runCollectionLifecycle(...)); clear on ok / recover on !ok-or-throw; AggregateError.
		function buildLifecycleCommand(
			spec: LifecycleSpec,
			stored: NonNullable<ReturnType<typeof readConfigFile>>,
			dirtyCollection: { name: string; mods: string[] } | undefined
		): CollectionLifecycleCommand {
			switch (spec.kind) {
				case 'create':
					return { type: 'create', request: { config: stored, dirtyCollection, name: spec.name, mods: [...spec.mods] } };
				case 'duplicate':
					return { type: 'duplicate', request: { config: stored, dirtyCollection, name: spec.name } };
				case 'rename':
					return { type: 'rename', request: { config: stored, dirtyCollection, name: spec.name } };
				case 'delete':
					return { type: 'delete', request: { config: stored, dirtyCollection } };
				case 'switch':
					return { type: 'switch', request: { config: stored, dirtyCollection, name: spec.name } };
			}
		}

		function recoverOrRethrow(root: string, error: unknown): never {
			try {
				recoverCollectionLifecycleJournal(root);
			} catch (recoveryError) {
				throw new AggregateError([error, recoveryError], 'Collection lifecycle failed and recovery could not complete');
			}
			throw error;
		}

		function executeEnvelope(
			r: RealSystem,
			spec: LifecycleSpec,
			probe: EnvelopeProbe
		): { result: import('../../shared/collection-lifecycle').CollectionLifecycleResult } {
			const stored = readConfigFile(path.join(r.root, 'config.json'), false);
			if (!stored?.activeCollection) throw new Error('seeded config is missing its active collection');
			const dirtyCollection = spec.dirtyMods === undefined ? undefined : { name: stored.activeCollection, mods: [...spec.dirtyMods] };
			const command = buildLifecycleCommand(spec, stored, dirtyCollection);
			const names = [stored.activeCollection, 'default', 'name' in spec ? spec.name : undefined].filter(
				(name): name is string => typeof name === 'string'
			);
			beginCollectionLifecycleJournal(r.root, names);
			probe.stage = 'begun';
			let result: import('../../shared/collection-lifecycle').CollectionLifecycleResult;
			try {
				probe.stage = 'lifecycle';
				result = Effect.runSync(runCollectionLifecycle(r.root, command));
			} catch (error) {
				recoverOrRethrow(r.root, error);
			}
			if (result.ok) clearCollectionLifecycleJournal(r.root);
			else recoverCollectionLifecycleJournal(r.root);
			return { result };
		}

		function armFault(fault: FaultSpec) {
			let seen = 0;
			let fired = false;
			const original = (fault.kind === 'renameSync' ? fs.renameSync : fs.unlinkSync) as unknown as (...args: unknown[]) => unknown;
			const implementation = (...args: unknown[]) => {
				if (!fired) {
					seen += 1;
					if (seen === fault.after) {
						fired = true;
						if (fault.when === 'before') throw new Error(`injected ${fault.kind} fault`);
						original(...args);
						throw new Error(`injected ${fault.kind} fault`);
					}
				}
				return original(...args);
			};
			return fault.kind === 'renameSync'
				? vi.spyOn(fs, 'renameSync').mockImplementation(implementation as unknown as typeof fs.renameSync)
				: vi.spyOn(fs, 'unlinkSync').mockImplementation(implementation as unknown as typeof fs.unlinkSync);
		}

		function applyEnvelopeOutcome(
			m: JournalModel,
			r: RealSystem,
			result: import('../../shared/collection-lifecycle').CollectionLifecycleResult,
			expected: ExpectedOutcome,
			snapshotRaw: RawSnapshot,
			expectExactOutcome: boolean
		): void {
			if (expectExactOutcome) expect(result.ok).toBe(expected.success);
			if (result.ok) {
				expect(expected.success).toBe(true);
				m.begun += 1;
				m.cleared += 1;
				m.started += 1;
				m.committed += 1;
				m.files = expected.files;
				m.active = expected.active;
				return;
			}
			m.begun += 1;
			m.recovered += 1;
			m.started += 1;
			m.rolledBack += 1;
			assertRawMatches(r.root, snapshotRaw);
		}

		function applyThrownOutcome(
			m: JournalModel,
			r: RealSystem,
			thrown: unknown,
			probe: EnvelopeProbe,
			expectExactOutcome: boolean,
			snapshot: { snapshotActive: string; snapshotFiles: Map<string, ModelFile>; snapshotRaw: RawSnapshot }
		): void {
			if (expectExactOutcome) throw thrown;
			if (fs.existsSync(journalFile(r.root))) {
				m.begun += 1;
				m.started += 1;
				m.pending = {
					files: snapshot.snapshotFiles,
					active: snapshot.snapshotActive,
					snapshotRaw: snapshot.snapshotRaw,
					countsAsStarted: true
				};
				return;
			}
			if (probe.stage !== 'init') {
				m.begun += 1;
				m.recovered += 1;
				m.started += 1;
				m.rolledBack += 1;
				assertRawMatches(r.root, snapshot.snapshotRaw);
			}
		}

		function driveLifecycle(
			m: JournalModel,
			r: RealSystem,
			spec: LifecycleSpec,
			fault: FaultSpec | undefined,
			expectExactOutcome: boolean
		): void {
			const snapshotRaw = captureRaw(r.root);
			const snapshotFiles = cloneFiles(m.files);
			const snapshotActive = m.active;
			const expected = computeExpected(m, spec);
			const probe: EnvelopeProbe = { stage: 'init' };
			const spy = fault ? armFault(fault) : undefined;
			let result: import('../../shared/collection-lifecycle').CollectionLifecycleResult | undefined;
			let thrown: unknown;
			let didThrow = false;
			try {
				result = executeEnvelope(r, spec, probe).result;
			} catch (error) {
				didThrow = true;
				thrown = error;
			} finally {
				spy?.mockRestore();
			}
			if (!didThrow && result) {
				applyEnvelopeOutcome(m, r, result, expected, snapshotRaw, expectExactOutcome);
				return;
			}
			applyThrownOutcome(m, r, thrown, probe, expectExactOutcome, { snapshotActive, snapshotFiles, snapshotRaw });
		}

		const describeMods = (mods: string[] | undefined) => (mods === undefined ? '-' : `[${mods.join(',')}]`);
		const describeSpec = (spec: LifecycleSpec) => {
			const dirty = spec.dirtyMods === undefined ? '' : `, dirty=${describeMods(spec.dirtyMods)}`;
			switch (spec.kind) {
				case 'create':
					return `create(${spec.name}, mods=${describeMods(spec.mods)}${dirty})`;
				case 'duplicate':
					return `duplicate(${spec.name}${dirty})`;
				case 'rename':
					return `rename(${spec.name}${dirty})`;
				case 'delete':
					return `delete(${spec.dirtyMods === undefined ? '' : `dirty=${describeMods(spec.dirtyMods)}`})`;
				case 'switch':
					return `switch(${spec.name}${dirty})`;
			}
		};
		const describeFault = (fault: FaultSpec) => `${fault.kind}#${fault.after}/${fault.when}`;

		class LifecycleCommand implements fc.Command<JournalModel, RealSystem> {
			constructor(private readonly spec: LifecycleSpec) {}
			check(): boolean {
				return true;
			}
			run(m: JournalModel, r: RealSystem): void {
				recoverPending(m, r);
				driveLifecycle(m, r, this.spec, undefined, true);
				assertInvariants(m, r);
			}
			toString(): string {
				return `lifecycle ${describeSpec(this.spec)}`;
			}
		}

		class CrashCommand implements fc.Command<JournalModel, RealSystem> {
			constructor(
				private readonly spec: LifecycleSpec,
				private readonly fault: FaultSpec
			) {}
			check(): boolean {
				return true;
			}
			run(m: JournalModel, r: RealSystem): void {
				recoverPending(m, r);
				driveLifecycle(m, r, this.spec, this.fault, false);
				assertInvariants(m, r);
			}
			toString(): string {
				return `crash ${describeSpec(this.spec)} fault=${describeFault(this.fault)}`;
			}
		}

		class CrashDuringRecoveryCommand implements fc.Command<JournalModel, RealSystem> {
			constructor(private readonly fault: FaultSpec) {}
			check(): boolean {
				return true;
			}
			run(m: JournalModel, r: RealSystem): void {
				recoverPending(m, r);
				const snapshotRaw = captureRaw(r.root);
				beginCollectionLifecycleJournal(r.root, [m.active, 'default', 'torn-orphan']);
				m.begun += 1;
				m.pending = { files: cloneFiles(m.files), active: m.active, snapshotRaw, countsAsStarted: false };
				const directory = collectionsDir(r.root);
				fs.writeFileSync(path.join(directory, 'torn-orphan.json'), JSON.stringify({ mods: ['local:torn'] }, null, 4));
				const activeFile = m.files.get(lower(m.active));
				if (activeFile)
					fs.writeFileSync(path.join(directory, `${activeFile.name}.json`), JSON.stringify({ mods: ['local:torn'] }, null, 4));
				const other = m.files.get('default');
				if (other && lower(other.name) !== lower(m.active)) fs.unlinkSync(path.join(directory, `${other.name}.json`));
				fs.writeFileSync(path.join(r.root, 'config.json'), JSON.stringify({ activeCollection: 'torn-missing' }));
				let crashed = false;
				const spy = armFault(this.fault);
				try {
					recoverCollectionLifecycleJournal(r.root);
				} catch {
					crashed = true;
				} finally {
					spy.mockRestore();
				}
				if (crashed) expect(fs.existsSync(journalFile(r.root))).toBe(true);
				recoverCollectionLifecycleJournal(r.root);
				m.recovered += 1;
				m.pending = null;
				assertRawMatches(r.root, snapshotRaw);
				recoverCollectionLifecycleJournal(r.root);
				expect(fs.existsSync(journalFile(r.root))).toBe(false);
				assertInvariants(m, r);
			}
			toString(): string {
				return `crashDuringRecovery fault=${describeFault(this.fault)}`;
			}
		}

		class RecoverCommand implements fc.Command<JournalModel, RealSystem> {
			check(): boolean {
				return true;
			}
			run(m: JournalModel, r: RealSystem): void {
				if (m.pending) recoverPending(m, r);
				else recoverCollectionLifecycleJournal(r.root);
				assertInvariants(m, r);
			}
			toString(): string {
				return 'recover';
			}
		}

		const modsArb = fc.uniqueArray(fc.constantFrom('local:a', 'local:b', 'local:c'), { maxLength: 3 });
		const dirtyArb = fc.option(modsArb, { nil: undefined });
		const nameArb = fc.constantFrom('default', 'alpha', 'Beta', 'beta', 'gamma');
		const lifecycleSpecArb = fc.oneof(
			fc.record({ kind: fc.constant('create' as const), name: nameArb, mods: modsArb, dirtyMods: dirtyArb }),
			fc.record({ kind: fc.constant('duplicate' as const), name: nameArb, dirtyMods: dirtyArb }),
			fc.record({ kind: fc.constant('rename' as const), name: nameArb, dirtyMods: dirtyArb }),
			fc.record({ kind: fc.constant('delete' as const), dirtyMods: dirtyArb }),
			fc.record({ kind: fc.constant('switch' as const), name: nameArb, dirtyMods: dirtyArb })
		);
		const whenArb = fc.oneof(fc.constant('before' as const), fc.constant('after' as const));
		const faultArb = fc.record({
			kind: fc.oneof(fc.constant('renameSync' as const), fc.constant('unlinkSync' as const)),
			after: fc.integer({ min: 1, max: 8 }),
			when: whenArb
		});
		const recoveryFaultArb = fc.oneof(
			fc.record({ kind: fc.constant('renameSync' as const), after: fc.integer({ min: 1, max: 2 }), when: whenArb }),
			fc.record({ kind: fc.constant('unlinkSync' as const), after: fc.constant(1 as const), when: whenArb })
		);
		const commandsArb = fc.commands<JournalModel, RealSystem>(
			[
				lifecycleSpecArb.map((spec) => new LifecycleCommand(spec)),
				fc.record({ spec: lifecycleSpecArb, fault: faultArb }).map(({ spec, fault }) => new CrashCommand(spec, fault)),
				recoveryFaultArb.map((fault) => new CrashDuringRecoveryCommand(fault)),
				fc.constant(new RecoverCommand())
			],
			{ maxCommands: 8 }
		);

		fc.assert(
			fc.property(commandsArb, (cmds) => {
				const roots: string[] = [];
				try {
					fc.modelRun(() => {
						const root = fs.mkdtempSync(path.join(os.tmpdir(), 'collection-lifecycle-model-'));
						roots.push(root);
						writeTestCollection(root, { name: 'default', mods: ['local:a'] });
						writeTestCollection(root, { name: 'alpha', mods: ['local:b'] });
						writeConfigFile(path.join(root, 'config.json'), createTestAppConfig({ activeCollection: 'default' }));
						const model: JournalModel = {
							files: new Map([
								['default', { name: 'default', mods: ['local:a'] }],
								['alpha', { name: 'alpha', mods: ['local:b'] }]
							]),
							active: 'default',
							pending: null,
							begun: 0,
							cleared: 0,
							recovered: 0,
							started: 0,
							committed: 0,
							rolledBack: 0
						};
						const real: RealSystem = { root };
						return { model, real };
					}, cmds);
				} finally {
					for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
				}
			}),
			{ seed: 20261209, numRuns: 25 }
		);
	}, 15_000);
});
