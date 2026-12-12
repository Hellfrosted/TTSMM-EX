import { getSteamDependencyName } from 'shared/workshop-dependency-snapshot';
import type { ModData } from '../model';
import { createModDependencyTargetSatisfactionPolicy, type NuterraSteamCompatibilityOptions } from '../model';

export function collectMissingWorkshopDependencies(
	mods: Iterable<ModData>,
	workshopMap: Map<bigint, ModData>,
	knownInvalidMods: Set<bigint> = new Set(),
	options: NuterraSteamCompatibilityOptions = {}
): Set<bigint> {
	const modDependencies = new Set<bigint>();
	const checkedDependencies = new Set<string>();
	const policy = createModDependencyTargetSatisfactionPolicy(options);
	const loadedWorkshopMods = [...workshopMap.values()];
	for (const mod of mods) {
		for (const dependency of mod.steamDependencies ?? []) {
			if (workshopMap.has(dependency) || knownInvalidMods.has(dependency)) {
				continue;
			}
			const dependencyName = getSteamDependencyName(mod.steamDependencyNames, dependency);
			// shortcut: outcome depends on the requesting mod's dependency name too, so memoize per id+name pair
			const checkedKey = `${dependency.toString()}:${dependencyName ?? ''}`;
			if (checkedDependencies.has(checkedKey)) {
				continue;
			}
			checkedDependencies.add(checkedKey);
			if (
				loadedWorkshopMods.some((loadedMod) =>
					policy.isDependencyTargetSatisfiedByMod({ workshopID: dependency, name: dependencyName }, loadedMod)
				)
			) {
				continue;
			}
			modDependencies.add(dependency);
		}
	}
	return modDependencies;
}
