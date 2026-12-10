import type { ModData } from './Mod';
import { getModDataId } from './Mod';

export const NUTERRASTEAM_BETA_WORKSHOP_ID = BigInt(2790966966);
export const NUTERRASTEAM_CANONICAL_MOD_ID = 'NuterraSteam';

export interface NuterraSteamCompatibilityOptions {
	treatNuterraSteamBetaAsEquivalent?: boolean;
}

export interface NuterraSteamBetaMatchingPolicy {
	readonly enabled: boolean;
	areDependencyTextsEquivalent(left: string | undefined | null, right: string | undefined | null): boolean;
	isModVariant(mod: ModData): boolean;
	isVariantText(value: string | undefined | null): boolean;
	normalizeDependencyId(modID: string | undefined | null): string | undefined;
}

function isNuterraSteamVariantText(value: string | undefined | null): boolean {
	if (!value) {
		return false;
	}

	const normalized = value.replace(/[^a-z0-9]/gi, '').toLowerCase();
	return normalized === 'nuterrasteam' || normalized === 'nuterrasteambeta';
}

function isNuterraSteamCompatibilityEnabled(options: NuterraSteamCompatibilityOptions = {}): boolean {
	return options.treatNuterraSteamBetaAsEquivalent !== false;
}

export function createNuterraSteamBetaMatchingPolicy(options: NuterraSteamCompatibilityOptions = {}): NuterraSteamBetaMatchingPolicy {
	const enabled = isNuterraSteamCompatibilityEnabled(options);
	// Dependency names repeat across mods/edges within a setup pass; the
	// variant-text regex only needs to run once per distinct id.
	const normalizeCache = new Map<string, string>();

	function normalizeDependencyId(modID: string | undefined | null): string | undefined {
		if (!modID) {
			return undefined;
		}
		const cached = normalizeCache.get(modID);
		if (cached !== undefined) {
			return cached;
		}
		const result = enabled && isNuterraSteamVariantText(modID) ? NUTERRASTEAM_CANONICAL_MOD_ID : modID;
		normalizeCache.set(modID, result);
		return result;
	}

	function areDependencyTextsEquivalent(left: string | undefined | null, right: string | undefined | null): boolean {
		if (!left || !right) {
			return false;
		}
		return left === right || (enabled && isNuterraSteamVariantText(left) && isNuterraSteamVariantText(right));
	}

	function isModVariant(mod: ModData): boolean {
		return isNuterraSteamVariantText(getModDataId(mod)) || isNuterraSteamVariantText(mod.name);
	}

	return {
		enabled,
		areDependencyTextsEquivalent,
		isModVariant,
		isVariantText: isNuterraSteamVariantText,
		normalizeDependencyId
	};
}
