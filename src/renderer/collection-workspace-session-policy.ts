import { type AppConfig, type CollectionErrors, type CollectionValidationOutcome, cloneCollection, type ModCollection } from 'model';
import { getCollectionValidationKey, type ValidationIssueSummary } from './collection-validation-run';
import {
	type ActiveCollectionDraftRuntimeFacts,
	type CollectionValidationStatus,
	getLaunchReadiness,
	type LaunchReadiness
} from './collection-workspace-runtime';

export interface CollectionWorkspaceValidationResult {
	draftKey: string;
	inventoryRevision?: number;
	errors?: CollectionErrors;
	outcome?: CollectionValidationOutcome;
	success: boolean;
	summary?: ValidationIssueSummary;
}

export interface CollectionWorkspaceSessionInput {
	activeCollection?: ModCollection;
	config: AppConfig;
	gameRunning?: boolean;
	hasUnsavedDraft: boolean;
	inventoryRevision?: number;
	launchingGame?: boolean;
	loadingMods?: boolean;
	runtimeFacts?: ActiveCollectionDraftRuntimeFacts;
	savingDraft?: boolean;
	validatingDraft?: boolean;
	validationResult?: CollectionWorkspaceValidationResult;
}

export interface CollectionWorkspaceSession {
	currentCollectionErrors?: CollectionErrors;
	currentValidationOutcome?: CollectionValidationOutcome;
	currentValidationStatus?: boolean;
	draft?: ModCollection;
	draftKey?: string;
	hasUnsavedDraft: boolean;
	launchReadiness: LaunchReadiness;
	savingDraft: boolean;
	validationResult?: CollectionWorkspaceValidationResult;
	validationStatus: CollectionValidationStatus;
	validatingDraft: boolean;
}

function getValidationStatus(input: {
	draftKey?: string;
	inventoryRevision?: number;
	validatingDraft?: boolean;
	validationResult?: CollectionWorkspaceValidationResult;
}): CollectionValidationStatus {
	if (input.validatingDraft) {
		return 'validating';
	}
	if (!input.draftKey || !input.validationResult) {
		return 'none';
	}
	if (
		input.validationResult.draftKey !== input.draftKey ||
		(input.validationResult.inventoryRevision ?? 0) !== (input.inventoryRevision ?? 0)
	) {
		return 'stale';
	}

	return input.validationResult.success ? 'passed' : 'failed';
}

function getCurrentValidationStatus(validationStatus: CollectionValidationStatus) {
	if (validationStatus === 'passed') {
		return true;
	}
	if (validationStatus === 'failed') {
		return false;
	}

	return undefined;
}

export function createCollectionWorkspaceValidationResult(input: {
	collection?: ModCollection;
	config: AppConfig;
	errors?: CollectionErrors;
	outcome?: CollectionValidationOutcome;
	success: boolean;
	summary?: ValidationIssueSummary;
}): CollectionWorkspaceValidationResult | undefined {
	const draftKey = getCollectionValidationKey(input.collection, input.config);
	if (!draftKey) {
		return undefined;
	}

	return {
		draftKey,
		errors: input.errors,
		outcome: input.outcome,
		success: input.success,
		summary: input.summary
	};
}

export function createCollectionWorkspaceSession(input: CollectionWorkspaceSessionInput): CollectionWorkspaceSession {
	const draft = input.activeCollection ? cloneCollection(input.activeCollection) : undefined;
	const draftKey = getCollectionValidationKey(draft, input.config);
	const runtimeFacts = input.runtimeFacts ?? {
		gameRunning: !!input.gameRunning,
		launchingGame: !!input.launchingGame,
		loadingMods: !!input.loadingMods,
		savingDraft: !!input.savingDraft
	};
	const validationStatus = getValidationStatus({
		draftKey,
		inventoryRevision: input.inventoryRevision,
		validatingDraft: input.validatingDraft,
		validationResult: input.validationResult
	});

	return {
		currentCollectionErrors: validationStatus === 'passed' || validationStatus === 'failed' ? input.validationResult?.errors : undefined,
		currentValidationOutcome: validationStatus === 'passed' || validationStatus === 'failed' ? input.validationResult?.outcome : undefined,
		currentValidationStatus: getCurrentValidationStatus(validationStatus),
		draft,
		draftKey,
		hasUnsavedDraft: input.hasUnsavedDraft,
		launchReadiness: getLaunchReadiness({
			draftKey,
			runtimeFacts,
			validatingDraft: input.validatingDraft,
			validationStatus
		}),
		savingDraft: runtimeFacts.savingDraft,
		validationResult: input.validationResult,
		validationStatus,
		validatingDraft: !!input.validatingDraft
	};
}
