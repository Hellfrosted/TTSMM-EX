// Shared scaffolding for the *-workload.mts benchmark scripts: a deterministic
// RNG and the time-boxed iteration loop they all use.

export function seededRandom(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

export function createPick(rand: () => number) {
	return <T,>(items: readonly T[]): T =>
		items[Math.floor(rand() * items.length)];
}

export function runTimedLoop(
	durationMs: number,
	iterate: (iteration: number) => void,
): { elapsedSeconds: number; iterations: number } {
	const startedAt = performance.now();
	let iterations = 0;
	while (performance.now() - startedAt < durationMs) {
		iterate(iterations);
		iterations += 1;
	}
	return { elapsedSeconds: (performance.now() - startedAt) / 1000, iterations };
}

export function buildWorkshopIds(modCount: number): bigint[] {
	return Array.from({ length: modCount }, (_, i) =>
		BigInt(2_600_000_000 + i * 7919),
	);
}

export function buildSteamDependencies(
	rand: () => number,
	pick: <T>(items: readonly T[]) => T,
	dependencyIds: readonly bigint[],
	nameChance: number,
	pickName: () => string,
): {
	steamDependencies: bigint[];
	steamDependencyNames: Record<string, string>;
} {
	const steamDependencies: bigint[] = [];
	const steamDependencyNames: Record<string, string> = {};
	const depCount = Math.floor(rand() * 7);
	for (let d = 0; d < depCount; d += 1) {
		const depId = pick(dependencyIds);
		steamDependencies.push(depId);
		if (rand() < nameChance) {
			steamDependencyNames[depId.toString()] = pickName();
		}
	}
	return { steamDependencies, steamDependencyNames };
}

export function addToMap(map: Map<string, number>, key: string, delta: number) {
	map.set(key, (map.get(key) ?? 0) + delta);
}

export function averageMs(
	values: Map<string, number>,
	counts: Map<string, number>,
	key: string,
): string {
	const total = values.get(key) ?? 0;
	const count = Math.max(1, counts.get(key) ?? 1);
	return (total / count).toFixed(3);
}
