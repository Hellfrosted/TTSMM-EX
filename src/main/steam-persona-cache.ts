import { Context, Deferred, Effect, Layer, Ref } from 'effect';
import Steamworks from './steamworks';
import { ValidGreenworksChannels } from './steamworks/types';

interface SteamPersonaApi {
	getFriendPersonaName: (steamID: string) => string;
	on: (channel: ValidGreenworksChannels.PERSONA_STATE_CHANGE, callback: (steamID: string) => void) => void;
	requestUserInformation: (steamID: string, nameOnly: boolean) => boolean;
}

interface PersonaLookup {
	deferred: Deferred.Deferred<string | undefined>;
	isNew: boolean;
}

function toRawSteamID(steamID: string | { getRawSteamID: () => string }): string {
	return typeof steamID === 'string' ? steamID : steamID.getRawSteamID();
}

function tryGetPersonaName(steamworks: SteamPersonaApi, steamID: string): string | null {
	try {
		const personaName = steamworks.getFriendPersonaName(steamID);
		if (personaName && personaName.trim().length > 0 && personaName !== '[unknown]') {
			return personaName;
		}
	} catch {
		return null;
	}
	return null;
}

export class SteamPersonaCache extends Context.Service<
	SteamPersonaCache,
	{
		readonly resolve: (steamID: string, timeoutMs?: number) => Effect.Effect<string | undefined>;
	}
>()('ttsmm/SteamPersonaCache') {
	static make = (steamworks: SteamPersonaApi) =>
		Effect.gen(function* () {
			const pendingLookups = yield* Ref.make(new Map<string, Deferred.Deferred<string | undefined>>());
			const listeningForPersonaChanges = yield* Ref.make(false);
			const resolvedNames = yield* Ref.make(new Map<string, string>());
			const services = yield* Effect.context();
			const runFork = Effect.runForkWith(services);

			const resolveLookup = (steamID: string, resolvedName: string | undefined, expectedLookup?: Deferred.Deferred<string | undefined>) =>
				Ref.modify(pendingLookups, (currentLookups) => {
					const pendingLookup = currentLookups.get(steamID);
					if (!pendingLookup || (expectedLookup && pendingLookup !== expectedLookup)) {
						return [undefined, currentLookups] as const;
					}
					const nextLookups = new Map(currentLookups);
					nextLookups.delete(steamID);
					return [pendingLookup, nextLookups] as const;
				}).pipe(
					Effect.flatMap((pendingLookup) =>
						pendingLookup ? Deferred.succeed(pendingLookup, resolvedName).pipe(Effect.asVoid) : Effect.void
					)
				);

			const recordPersonaName = (steamID: string, resolvedName: string) =>
				Ref.update(resolvedNames, (currentNames) => new Map(currentNames).set(steamID, resolvedName)).pipe(
					Effect.andThen(resolveLookup(steamID, resolvedName))
				);

			const ensurePersonaChangeListener = Ref.modify(listeningForPersonaChanges, (isListening) => [!isListening, true] as const).pipe(
				Effect.flatMap((shouldListen) =>
					shouldListen
						? Effect.sync(() => {
								// greenworks emits a SteamID object here, not a raw string id.
								steamworks.on(ValidGreenworksChannels.PERSONA_STATE_CHANGE, (steamID: string | { getRawSteamID: () => string }) => {
									const rawSteamID = toRawSteamID(steamID);
									const resolvedName = tryGetPersonaName(steamworks, rawSteamID);
									if (resolvedName) {
										runFork(recordPersonaName(rawSteamID, resolvedName));
									}
								});
							})
						: Effect.void
				)
			);

			const resolve = Effect.fn('SteamPersonaCache.resolve')(function* (
				steamID: string,
				timeoutMs = 5000
			): Effect.fn.Return<string | undefined> {
				const cachedName = yield* Ref.get(resolvedNames).pipe(Effect.map((currentNames) => currentNames.get(steamID)));
				if (cachedName !== undefined) {
					return cachedName;
				}

				yield* ensurePersonaChangeListener;

				const currentPersonaName = tryGetPersonaName(steamworks, steamID);
				if (currentPersonaName) {
					yield* Ref.update(resolvedNames, (currentNames) => new Map(currentNames).set(steamID, currentPersonaName));
					return currentPersonaName;
				}

				const deferred = yield* Deferred.make<string | undefined>();
				const lookup = yield* Ref.modify(
					pendingLookups,
					(currentLookups): readonly [PersonaLookup, Map<string, Deferred.Deferred<string | undefined>>] => {
						const pendingLookup = currentLookups.get(steamID);
						if (pendingLookup) {
							return [{ deferred: pendingLookup, isNew: false }, currentLookups] as const;
						}
						const nextLookups = new Map(currentLookups);
						nextLookups.set(steamID, deferred);
						return [{ deferred, isNew: true }, nextLookups] as const;
					}
				);

				if (lookup.isNew) {
					yield* Effect.sleep(`${timeoutMs} millis`).pipe(
						Effect.andThen(resolveLookup(steamID, undefined, lookup.deferred)),
						Effect.forkDetach({ startImmediately: true })
					);
					yield* Effect.sync(() => {
						try {
							const requestStarted = steamworks.requestUserInformation(steamID, true);
							if (!requestStarted) {
								const currentName = tryGetPersonaName(steamworks, steamID);
								runFork(currentName ? recordPersonaName(steamID, currentName) : resolveLookup(steamID, undefined, lookup.deferred));
							}
						} catch {
							runFork(resolveLookup(steamID, undefined, lookup.deferred));
						}
					});
				}

				return yield* Deferred.await(lookup.deferred);
			});

			return SteamPersonaCache.of({
				resolve
			});
		});

	static readonly layer = Layer.effect(SteamPersonaCache, SteamPersonaCache.make(Steamworks));
}

export const SteamPersonaCacheLive = SteamPersonaCache.layer;
