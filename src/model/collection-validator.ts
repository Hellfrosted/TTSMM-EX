import { Effect } from 'effect';
import { toEffectOperationError } from 'shared/effect-errors';
import { type CollectionErrors, type ModErrors } from './CollectionValidation';
import { getModDataId, type ModData, type ModDescriptor, ModType } from './Mod';
import { type ModCollection } from './ModCollection';
import { getDependencies, getDescriptor, type SessionMods } from './SessionMods';

export interface ValidationLogger {
	debug: (...args: unknown[]) => void;
	error: (...args: unknown[]) => void;
}

function applyWorkshopStatusErrors(session: SessionMods, modData: ModData, modErrors: ModErrors) {
	if (!modData.subscribed) {
		modErrors.notSubscribed = true;
	}
	if (modData.needsUpdate) {
		modErrors.needsUpdate = true;
	}
	if (!modData.installed) {
		modErrors.notInstalled = true;
	}
	// hasKnownSnapshot is true exactly when steamDependencies is present.
	if (modData.steamDependencies === undefined && getDependencies(session, modData).length > 0) {
		modErrors.unknownWorkshopDependencies = true;
	}
}

function validateMod(session: SessionMods, modData: ModData, logger?: ValidationLogger): ModErrors {
	logger?.debug(`validating ${modData.name}`);
	const thisModErrors: ModErrors = {};

	const id = getModDataId(modData);
	if ((!id || id.length <= 0) && !modData.workshopID) {
		thisModErrors.invalidId = true;
	}

	if (modData.type === ModType.WORKSHOP) {
		applyWorkshopStatusErrors(session, modData, thisModErrors);
	}
	return thisModErrors;
}

function getConflictingSelections(
	descriptorToActiveMap: Map<ModDescriptor, string[]>,
	descriptor: ModDescriptor,
	modData: ModData,
	duplicateSelections: Set<string>
): string[] | undefined {
	const activeForDescriptor = descriptorToActiveMap.get(descriptor)!;
	const hasDuplicateSelection = duplicateSelections.has(modData.uid);
	if (activeForDescriptor.length <= 1 && !hasDuplicateSelection) {
		return undefined;
	}
	const conflictingSelections = activeForDescriptor.filter((uid) => uid !== modData.uid);
	if (hasDuplicateSelection) {
		conflictingSelections.push(modData.uid);
	}
	return conflictingSelections.length > 0 ? [...new Set(conflictingSelections)] : undefined;
}

function validatePresentMod(
	session: SessionMods,
	modData: ModData,
	descriptor: ModDescriptor | undefined,
	descriptorToActiveMap: Map<ModDescriptor, string[]>,
	duplicateSelections: Set<string>,
	presentDescriptors: Set<ModDescriptor>,
	logger?: ValidationLogger
): ModErrors {
	const modErrors: ModErrors = validateMod(session, modData, logger);

	if (descriptor) {
		const conflictingSelections = getConflictingSelections(descriptorToActiveMap, descriptor, modData, duplicateSelections);
		if (conflictingSelections) {
			modErrors.incompatibleMods = conflictingSelections;
		}

		const dependencies = getDependencies(session, modData);
		if (dependencies.length > 0) {
			const missingDependencies = dependencies.filter((dependency) => {
				return !presentDescriptors.has(dependency);
			});
			if (missingDependencies.length > 0) {
				modErrors.missingDependencies = missingDependencies;
			}
		}
	}

	return modErrors;
}

export const validateCollection = Effect.fnUntraced(function* (session: SessionMods, collection: ModCollection, logger?: ValidationLogger) {
	return yield* Effect.try({
		try: () => {
			const errors: CollectionErrors = {};
			const duplicateSelections = new Set<string>();
			const activeUidCounts = new Map<string, number>();
			collection.mods.forEach((uid) => {
				const nextCount = (activeUidCounts.get(uid) || 0) + 1;
				activeUidCounts.set(uid, nextCount);
				if (nextCount > 1) {
					duplicateSelections.add(uid);
				}
			});

			const descriptorToActiveMap: Map<ModDescriptor, string[]> = new Map();
			const presentDescriptorsList = collection.mods.map((uid) => {
				const modData = session.modIdToModDataMap.get(uid);
				if (modData) {
					const descriptor = getDescriptor(session, modData);
					if (descriptor) {
						const existingList = descriptorToActiveMap.get(descriptor);
						if (existingList) {
							existingList.push(modData.uid);
						} else {
							descriptorToActiveMap.set(descriptor, [modData.uid]);
						}
					}
					return {
						descriptor,
						modData
					};
				}
				return undefined;
			});
			const presentDescriptors: Set<ModDescriptor> = new Set(descriptorToActiveMap.keys());
			presentDescriptorsList.forEach((wrappedDescriptor, i: number) => {
				if (wrappedDescriptor) {
					const { modData, descriptor } = wrappedDescriptor;
					const modErrors = validatePresentMod(
						session,
						modData,
						descriptor,
						descriptorToActiveMap,
						duplicateSelections,
						presentDescriptors,
						logger
					);

					if (Object.keys(modErrors).length > 0) {
						errors[modData.uid] = modErrors;
					}
				} else {
					errors[collection.mods[i]] = {
						invalidId: true
					};
				}
			});

			return errors;
		},
		catch: (error) => {
			logger?.error('Failed to perform collection validation');
			logger?.error(error);
			return toEffectOperationError('validate collection', error);
		}
	});
});
