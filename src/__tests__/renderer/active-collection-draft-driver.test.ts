import { describe, expect, it, vi } from 'vite-plus/test';
import { CollectionManagerModalType, type ModCollection } from '../../model';
import {
	type ActiveCollectionDraftDriverAdapters,
	type ActiveCollectionDraftDriverFacts,
	createActiveCollectionDraftDriver
} from '../../renderer/active-collection-draft-driver';
import { DEFAULT_CONFIG } from '../../renderer/Constants';
import {
	type CollectionValidationRunOutcome,
	type CollectionWorkspaceValidationResult,
	createCollectionWorkspaceValidationResult,
	toggleCollectionDraftMod
} from '../../renderer/collection-workspace-session';

const summary = {
	affectedMods: 0,
	missingDependencies: 0,
	incompatibleMods: 0,
	invalidIds: 0,
	subscriptionIssues: 0,
	installIssues: 0,
	updateIssues: 0,
	unknownWorkshopDependencies: 0
};

function collection(mods: string[]): ModCollection {
	return {
		name: 'default',
		mods
	};
}

function validationResult(validatedCollection: ModCollection, success = true): CollectionWorkspaceValidationResult {
	const result = createCollectionWorkspaceValidationResult({
		collection: validatedCollection,
		config: DEFAULT_CONFIG,
		success,
		summary
	});
	if (!result) {
		throw new Error('Expected validation result');
	}
	return result;
}

async function flushPromises() {
	await Promise.resolve();
	await Promise.resolve();
}

function createDriverHarness(
	options: {
		draft?: ModCollection;
		facts?: Partial<ActiveCollectionDraftDriverFacts>;
		validateDraft?: ActiveCollectionDraftDriverAdapters['validateDraft'];
	} = {}
) {
	const facts: ActiveCollectionDraftDriverFacts = {
		gameRunning: false,
		launchingGame: false,
		loadingMods: false,
		savingDraft: false,
		...options.facts
	};
	const adapters: ActiveCollectionDraftDriverAdapters = {
		cancelValidation: vi.fn<ActiveCollectionDraftDriverAdapters['cancelValidation']>(),
		clearCollectionErrors: vi.fn<ActiveCollectionDraftDriverAdapters['clearCollectionErrors']>(),
		clearLaunchState: vi.fn<ActiveCollectionDraftDriverAdapters['clearLaunchState']>(),
		launchDraft: vi.fn<ActiveCollectionDraftDriverAdapters['launchDraft']>(),
		openModal: vi.fn<ActiveCollectionDraftDriverAdapters['openModal']>(),
		persistDraft: vi.fn<ActiveCollectionDraftDriverAdapters['persistDraft']>(async () => {}),
		recalculateModData: vi.fn<ActiveCollectionDraftDriverAdapters['recalculateModData']>(),
		setLaunchingGame: vi.fn<ActiveCollectionDraftDriverAdapters['setLaunchingGame']>((launchingGame) => {
			facts.launchingGame = launchingGame;
		}),
		validateDraft:
			options.validateDraft ??
			vi.fn<ActiveCollectionDraftDriverAdapters['validateDraft']>(async (draft) => ({
				type: 'recorded-current-result',
				validationResult: validationResult(draft ?? collection(['local:a']))
			}))
	};
	const driver = createActiveCollectionDraftDriver({
		initial: {
			config: DEFAULT_CONFIG,
			draft: options.draft
		},
		initialFacts: facts,
		adapters
	});

	return { adapters, driver, facts };
}

describe('active-collection-draft-driver', () => {
	it('settles a launch when its draft disappears before the save effect runs', () => {
		const { adapters, driver } = createDriverHarness({ draft: collection(['local:a']) });
		driver.dispatch({ type: 'has-unsaved-draft-changed', hasUnsavedDraft: true });
		const unsubscribe = driver.subscribe(() => {
			unsubscribe();
			driver.dispatch({ type: 'has-unsaved-draft-changed', hasUnsavedDraft: false });
			driver.dispatch({
				type: 'active-draft-changed',
				config: DEFAULT_CONFIG,
				currentDraft: undefined
			});
		});
		driver.dispatch({ type: 'launch-anyway-requested' });
		expect(adapters.persistDraft).not.toHaveBeenCalled();
		expect(driver.getSnapshot().draft).toBeUndefined();
		expect(driver.getSnapshot().launchReadiness.blockers).toContain('missing-draft');
		expect(driver.getSnapshot().launchReadiness.blockers).not.toContain('launching-game');
	});

	it('settles a launch if its save adapter rejects before reporting a result', async () => {
		const draft = collection(['local:a']);
		const { adapters, driver } = createDriverHarness({ draft });
		vi.mocked(adapters.persistDraft).mockRejectedValueOnce(new Error('save failed'));
		driver.dispatch({ type: 'has-unsaved-draft-changed', hasUnsavedDraft: true });
		driver.dispatch({ type: 'launch-anyway-requested' });
		await flushPromises();
		expect(driver.getWorkflowState().runtimeFacts.launchingGame).toBe(false);
		expect(driver.getWorkflowState().pendingLaunchSaveId).toBeUndefined();
		expect(adapters.clearLaunchState).toHaveBeenCalledOnce();
	});
	it('keeps launch ownership while external facts change and settles when the launch fails', async () => {
		const draft = collection(['local:a']);
		const { adapters, driver } = createDriverHarness({ draft });
		let fail!: (reason: Error) => void;
		vi.mocked(adapters.launchDraft).mockReturnValue(
			new Promise<void>((_resolve, reject) => {
				fail = reject;
			})
		);
		driver.dispatch({ type: 'launch-anyway-requested' });
		driver.dispatch({
			type: 'runtime-facts-changed',
			facts: { gameRunning: false, loadingMods: false, savingDraft: false }
		});
		fail(new Error('launch failed'));
		await flushPromises();
		expect(adapters.clearLaunchState).toHaveBeenCalledOnce();
	});
	it('saves a fresh validated draft before launching', async () => {
		const draft = collection(['local:a']);
		const { adapters, driver } = createDriverHarness({ draft });

		driver.dispatch({
			type: 'validate-requested'
		});
		await flushPromises();
		driver.dispatch({ type: 'launch-requested' });

		expect(adapters.setLaunchingGame).toHaveBeenCalledWith(true);
		expect(adapters.persistDraft).toHaveBeenCalledWith(draft, 1);
		expect(adapters.launchDraft).not.toHaveBeenCalled();

		driver.dispatch({
			type: 'collection-content-save-completed',
			completion: {
				launchSaveId: 1,
				pureSave: true,
				savedCollection: draft,
				writeAccepted: true
			}
		});

		expect(adapters.launchDraft).toHaveBeenCalledOnce();
		expect(adapters.launchDraft).toHaveBeenCalledWith(draft);
	});

	it('validates an edited draft through the driver before launch', async () => {
		const originalDraft = collection(['local:a']);
		const editedDraft = collection(['local:a', 'local:b']);
		const validateDraft = vi.fn<ActiveCollectionDraftDriverAdapters['validateDraft']>(
			async (): Promise<CollectionValidationRunOutcome> => ({
				type: 'recorded-current-result',
				validationResult: validationResult(editedDraft)
			})
		);
		const { adapters, driver } = createDriverHarness({ draft: originalDraft, validateDraft });

		driver.dispatch({
			type: 'active-draft-edited',
			edit: toggleCollectionDraftMod({
				checked: true,
				collection: originalDraft,
				modManagerUid: 'workshop:1',
				uid: 'local:b'
			})
		});
		await flushPromises();
		driver.dispatch({ type: 'launch-requested' });

		expect(validateDraft).toHaveBeenCalledWith(editedDraft, false, undefined);
		expect(adapters.persistDraft).toHaveBeenCalledWith(editedDraft, 1);
	});

	it('opens validation errors and clears launching when launch-triggered validation fails', async () => {
		const draft = collection(['local:a']);
		const validateDraft = vi.fn<ActiveCollectionDraftDriverAdapters['validateDraft']>(
			async (): Promise<CollectionValidationRunOutcome> => ({
				type: 'recorded-failed-result',
				modalType: CollectionManagerModalType.ERRORS_FOUND,
				validationResult: validationResult(draft, false)
			})
		);
		const { adapters, driver } = createDriverHarness({ draft, validateDraft });

		driver.dispatch({ type: 'launch-requested' });
		await flushPromises();

		expect(adapters.openModal).toHaveBeenCalledWith(CollectionManagerModalType.ERRORS_FOUND);
		expect(adapters.clearLaunchState).toHaveBeenCalled();
		expect(adapters.persistDraft).not.toHaveBeenCalled();
	});

	it('ignores an earlier validation when a later validation completes first', async () => {
		const firstDraft = collection(['local:a']);
		const secondDraft = collection(['local:a', 'local:b']);
		const completions: Array<(outcome: CollectionValidationRunOutcome) => void> = [];
		const validateDraft = vi.fn<ActiveCollectionDraftDriverAdapters['validateDraft']>(
			() =>
				new Promise<CollectionValidationRunOutcome>((resolve) => {
					completions.push(resolve);
				})
		);
		const { driver } = createDriverHarness({ draft: firstDraft, validateDraft });

		driver.dispatch({ type: 'validate-requested' });
		driver.dispatch({
			type: 'active-draft-edited',
			edit: toggleCollectionDraftMod({
				checked: true,
				collection: firstDraft,
				modManagerUid: 'workshop:1',
				uid: 'local:b'
			})
		});

		completions[1]?.({
			type: 'recorded-current-result',
			validationResult: validationResult(secondDraft)
		});
		await flushPromises();
		completions[0]?.({
			type: 'recorded-current-result',
			validationResult: validationResult(firstDraft)
		});
		await flushPromises();

		expect(validateDraft).toHaveBeenNthCalledWith(1, firstDraft, false, undefined);
		expect(validateDraft).toHaveBeenNthCalledWith(2, secondDraft, false, undefined);
		expect(driver.getSnapshot().draft).toEqual(secondDraft);
		expect(driver.getSnapshot().validationResult).toEqual(validationResult(secondDraft));
	});

	it('preserves dirty draft on ordinary authoritative refresh and replaces it on lifecycle result', () => {
		const originalDraft = collection(['local:a']);
		const editedDraft = collection(['local:a', 'local:b']);
		const authoritativeRefresh = collection(['remote:a']);
		const lifecycleCollection = collection(['accepted:a']);
		const { driver } = createDriverHarness({ draft: originalDraft });

		driver.dispatch({
			type: 'active-draft-edited',
			edit: toggleCollectionDraftMod({
				checked: true,
				collection: originalDraft,
				modManagerUid: 'workshop:1',
				uid: 'local:b'
			})
		});
		driver.dispatch({
			type: 'active-draft-changed',
			config: DEFAULT_CONFIG,
			currentDraft: authoritativeRefresh
		});

		expect(driver.getSnapshot().draft).toEqual(editedDraft);
		expect(driver.getSnapshot().hasUnsavedDraft).toBe(true);

		driver.dispatch({
			type: 'collection-lifecycle-result-applied',
			config: DEFAULT_CONFIG,
			currentDraft: lifecycleCollection
		});

		expect(driver.getSnapshot().draft).toEqual(lifecycleCollection);
		expect(driver.getSnapshot().hasUnsavedDraft).toBe(false);
	});

	it('updates launch readiness from explicit runtime facts', () => {
		const draft = collection(['local:a']);
		const { driver } = createDriverHarness({ draft });

		driver.dispatch({
			type: 'runtime-facts-changed',
			facts: {
				gameRunning: true,
				launchingGame: false,
				loadingMods: false,
				savingDraft: false
			}
		});

		expect(driver.getSnapshot().launchReadiness.blockers).toContain('game-running');

		driver.dispatch({
			type: 'runtime-facts-changed',
			facts: {
				gameRunning: false,
				launchingGame: false,
				loadingMods: false,
				savingDraft: false
			}
		});

		expect(driver.getSnapshot().launchReadiness.blockers).not.toContain('game-running');
	});

	it('cancels launch intent when the draft is edited during save', async () => {
		const draft = collection(['local:a']);
		const { adapters, driver } = createDriverHarness({ draft });
		driver.dispatch({ type: 'launch-requested' });
		await flushPromises();
		expect(adapters.persistDraft).toHaveBeenCalled();

		driver.dispatch({
			type: 'active-draft-edited',
			edit: { blockedModManagerDeselect: false, nextDraft: collection(['local:b']) }
		});
		driver.dispatch({
			type: 'collection-content-save-completed',
			completion: { pureSave: false, writeAccepted: true, savedCollection: draft }
		});

		expect(adapters.clearLaunchState).toHaveBeenCalled();
		expect(adapters.launchDraft).not.toHaveBeenCalled();
		expect(driver.getSnapshot().draft).toEqual(collection(['local:b']));
		expect(driver.getSnapshot().hasUnsavedDraft).toBe(true);
	});

	it('rejects a completion after inventory changes and keeps the last result stale', async () => {
		const draft = collection(['local:a']);
		let finish: ((value: CollectionValidationRunOutcome) => void) | undefined;
		const { driver, adapters } = createDriverHarness({ draft });
		driver.dispatch({ type: 'validate-requested' });
		await flushPromises();
		expect(driver.getSnapshot().validationStatus).toBe('passed');
		vi.mocked(adapters.validateDraft).mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				})
		);
		driver.dispatch({ type: 'validate-requested' });
		driver.dispatch({ type: 'inventory-changed' });
		finish?.({ type: 'recorded-current-result', validationResult: validationResult(draft, false) });
		await flushPromises();
		expect(driver.getSnapshot().validationStatus).toBe('stale');
		expect(driver.getSnapshot().validationResult?.success).toBe(true);
		expect(adapters.cancelValidation).toHaveBeenCalled();
	});

	it('does not launch after inventory changes during save', async () => {
		const draft = collection(['local:a']);
		const { driver, adapters } = createDriverHarness({ draft });
		driver.dispatch({ type: 'launch-requested' });
		await flushPromises();
		driver.dispatch({ type: 'inventory-changed' });
		driver.dispatch({
			type: 'collection-content-save-completed',
			completion: { pureSave: false, savedCollection: draft, writeAccepted: true }
		});
		expect(adapters.clearLaunchState).toHaveBeenCalled();
		expect(adapters.launchDraft).not.toHaveBeenCalled();
	});

	it('ignores an older save after a lifecycle replacement', async () => {
		const oldDraft = collection(['local:a']);
		const replacement = { name: 'other', mods: ['local:b'] };
		const { driver, adapters } = createDriverHarness({ draft: oldDraft });
		driver.dispatch({ type: 'launch-requested' });
		await flushPromises();
		const draftGeneration = driver.getWorkflowState().draftGeneration;
		driver.dispatch({
			type: 'collection-lifecycle-result-applied',
			config: DEFAULT_CONFIG,
			currentDraft: replacement
		});
		driver.dispatch({
			type: 'collection-content-save-completed',
			completion: {
				draftGeneration,
				pureSave: false,
				savedCollection: oldDraft,
				writeAccepted: true
			}
		});
		expect(driver.getSnapshot().draft).toEqual(replacement);
		expect(driver.getSnapshot().hasUnsavedDraft).toBe(false);
		expect(adapters.launchDraft).not.toHaveBeenCalled();
	});

	it('rejects a late result after accepted lifecycle replacement even for the same draft', async () => {
		const draft = collection(['local:a']);
		let finish: ((value: CollectionValidationRunOutcome) => void) | undefined;
		const { driver, adapters } = createDriverHarness({
			draft,
			validateDraft: () =>
				new Promise((resolve) => {
					finish = resolve;
				})
		});
		driver.dispatch({ type: 'launch-requested' });
		driver.dispatch({
			type: 'collection-lifecycle-result-applied',
			config: DEFAULT_CONFIG,
			currentDraft: draft
		});
		finish?.({ type: 'recorded-current-result', validationResult: validationResult(draft) });
		await flushPromises();
		expect(driver.getSnapshot().validationStatus).toBe('none');
		expect(adapters.clearLaunchState).toHaveBeenCalled();
		expect(adapters.persistDraft).not.toHaveBeenCalled();
	});

	it.each([true, false])('accepts an override only when its config is accepted before completion (%s)', async (acceptFirst) => {
		const draft = collection(['local:a']);
		const config = {
			...DEFAULT_CONFIG,
			userOverrides: new Map([['local:a', { id: 'changed' }]])
		};
		let finish: ((value: CollectionValidationRunOutcome) => void) | undefined;
		const { driver } = createDriverHarness({
			draft,
			validateDraft: () =>
				new Promise((resolve) => {
					finish = resolve;
				})
		});
		driver.dispatch({ type: 'validate-requested', options: { config } });
		const result = createCollectionWorkspaceValidationResult({
			collection: draft,
			config,
			success: true
		});
		if (!result) throw new Error('Expected result');
		if (acceptFirst) driver.dispatch({ type: 'active-draft-changed', config, currentDraft: draft });
		finish?.({ type: 'recorded-current-result', validationResult: result });
		await flushPromises();
		if (!acceptFirst) driver.dispatch({ type: 'active-draft-changed', config, currentDraft: draft });
		expect(driver.getSnapshot().validationStatus).toBe(acceptFirst ? 'passed' : 'none');
	});

	it('cancels validation and ignores late completion after dispose', async () => {
		const draft = collection(['local:a']);
		let completeValidation: ((outcome: CollectionValidationRunOutcome) => void) | undefined;
		const validateDraft = vi.fn<ActiveCollectionDraftDriverAdapters['validateDraft']>(
			() =>
				new Promise<CollectionValidationRunOutcome>((resolve) => {
					completeValidation = resolve;
				})
		);
		const { adapters, driver } = createDriverHarness({ draft, validateDraft });

		driver.dispatch({ type: 'validate-requested' });
		driver.dispose();
		completeValidation?.({
			type: 'recorded-current-result',
			validationResult: validationResult(draft)
		});
		await flushPromises();

		expect(adapters.cancelValidation).toHaveBeenCalled();
		expect(driver.getSnapshot().validationStatus).toBe('validating');
	});

	it('clears validating state when validation has no Active Collection Draft', async () => {
		const validateDraft = vi.fn<ActiveCollectionDraftDriverAdapters['validateDraft']>(
			async (): Promise<CollectionValidationRunOutcome> => ({
				type: 'missing-active-collection'
			})
		);
		const { driver } = createDriverHarness({ validateDraft });

		driver.dispatch({ type: 'validate-requested' });
		expect(driver.getSnapshot().validationStatus).toBe('validating');
		await flushPromises();

		expect(driver.getSnapshot().validationStatus).toBe('none');
	});

	it('retains a fresh accepted result when a rerun fails without an input change', async () => {
		const draft = collection(['local:a']);
		const { driver, adapters } = createDriverHarness({ draft });
		driver.dispatch({ type: 'validate-requested' });
		await flushPromises();
		vi.mocked(adapters.validateDraft).mockRejectedValueOnce(new Error('failed'));
		driver.dispatch({ type: 'validate-requested' });
		await flushPromises();
		expect(driver.getSnapshot().validationStatus).toBe('passed');
		expect(driver.getSnapshot().validationResult?.success).toBe(true);
	});

	it('clears validating state when the validation adapter rejects', async () => {
		const validateDraft = vi.fn<ActiveCollectionDraftDriverAdapters['validateDraft']>(async (): Promise<CollectionValidationRunOutcome> => {
			throw new Error('validation adapter failed');
		});
		const { driver } = createDriverHarness({ draft: collection(['local:a']), validateDraft });

		driver.dispatch({ type: 'validate-requested' });
		expect(driver.getSnapshot().validationStatus).toBe('validating');
		await flushPromises();

		expect(driver.getSnapshot().validationStatus).toBe('none');
	});
});
