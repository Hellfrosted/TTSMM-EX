import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import electronPath from 'electron';
import { releaseAppNodeModulesPath, repoRoot } from './lib/paths';
import { fenceMessage } from './lib/terminal-style';

if (typeof electronPath !== 'string') {
	throw new Error('Electron binary path is not a string.');
}
const electronBinary = electronPath;
const outputPath = path.join(os.tmpdir(), 'ttsmm-workshop-snapshot-output.json');
const workerDir = path.join(repoRoot, 'scripts', '.tmp');
const workerPath = path.join(workerDir, 'ttsmm-workshop-snapshot-worker.ts');
const steamworksModulePath = path.join(repoRoot, 'src', 'main', 'steamworks', 'index.ts').replace(/\\/g, '/');
const snapshotPath = path.join(repoRoot, 'src', 'main', 'workshop-snapshot.json');
const expectedAppId = 285920;

function cleanup() {
	if (fs.existsSync(outputPath)) {
		fs.rmSync(outputPath, { force: true });
	}
	if (fs.existsSync(workerPath)) {
		fs.rmSync(workerPath, { force: true });
	}
	if (fs.existsSync(workerDir) && fs.readdirSync(workerDir).length === 0) {
		fs.rmSync(workerDir, { recursive: true, force: true });
	}
}

const workerScript = `
import fs from 'fs';
import Steamworks, { UGCMatchingType, UGCQueryType } from '${steamworksModulePath}';

const APP_ID = ${expectedAppId};
const CHUNK_SIZE = 50;
const PERSONA_STATE_CHANGE = 'persona-state-change';

function writeOutput(value) {
	fs.writeFileSync(${JSON.stringify(outputPath)}, JSON.stringify(value, null, 2));
}

function usablePersonaName(name) {
	return typeof name === 'string' && name.length > 0 && name !== '[unknown]';
}

(async () => {
	try {
		if (!Steamworks.init()) {
			throw new Error('Steamworks.init() returned false. Steam may not be running.');
		}
		if (Steamworks.getAppId() !== APP_ID) {
			throw new Error('Unexpected Steam app id: ' + Steamworks.getAppId());
		}

		const getPage = (pageNum) =>
			new Promise((resolve, reject) => {
				Steamworks.ugcGetItems({
					options: { app_id: APP_ID, page_num: pageNum, required_tag: 'Mods' },
					ugc_matching_type: UGCMatchingType.ItemsReadyToUse,
					ugc_query_type: UGCQueryType.RankedByPublicationDate,
					success_callback: resolve,
					error_callback: reject
				});
			});

		const enumeratedIds = new Set();
		let totalItems = Number.POSITIVE_INFINITY;
		for (let pageNum = 1; enumeratedIds.size < totalItems && pageNum <= 100; pageNum += 1) {
			const page = await getPage(pageNum);
			totalItems = page.totalItems;
			if (!page.items || page.items.length === 0) {
				break;
			}
			for (const item of page.items) {
				enumeratedIds.add(item.publishedFileId.toString());
			}
		}

		const fetchChunk = (chunk) =>
			new Promise((resolve, reject) => {
				Steamworks.getUGCDetails(chunk, resolve, reject);
			});

		const detailsById = new Map();
		const enumeratedList = [...enumeratedIds];
		for (let index = 0; index < enumeratedList.length; index += CHUNK_SIZE) {
			const details = await fetchChunk(enumeratedList.slice(index, index + CHUNK_SIZE));
			for (const detail of details) {
				detailsById.set(detail.publishedFileId.toString(), detail);
			}
		}

		const usableDetails = [...detailsById.values()].filter((detail) => detail.result === 1);
		const ownerIds = [...new Set(usableDetails.map((detail) => detail.steamIDOwner.toString()))];
		const personaNames = new Map();
		for (const ownerId of ownerIds) {
			const name = Steamworks.getFriendPersonaName(ownerId);
			if (usablePersonaName(name)) {
				personaNames.set(ownerId, name);
			}
		}
		const unknownOwnerIds = ownerIds.filter((ownerId) => !personaNames.has(ownerId));
		if (unknownOwnerIds.length > 0) {
			await new Promise((resolveWait) => {
				let settled = false;
				const done = () => {
					if (!settled) {
						settled = true;
						resolveWait(undefined);
					}
				};
				Steamworks.on(PERSONA_STATE_CHANGE, (steamID) => {
					const name = Steamworks.getFriendPersonaName(steamID);
					if (usablePersonaName(name)) {
						personaNames.set(steamID.toString(), name);
					}
					if (ownerIds.every((ownerId) => personaNames.has(ownerId))) {
						done();
					}
				});
				for (const ownerId of unknownOwnerIds) {
					try {
						Steamworks.requestUserInformation(ownerId, true);
					} catch {
						// Persona stays unresolved; authorName ships as null.
					}
				}
				setTimeout(done, 15000);
			});
			for (const ownerId of unknownOwnerIds) {
				if (!personaNames.has(ownerId)) {
					const name = Steamworks.getFriendPersonaName(ownerId);
					if (usablePersonaName(name)) {
						personaNames.set(ownerId, name);
					}
				}
			}
		}

		const items = usableDetails
			.map((detail) => ({
				workshopID: detail.publishedFileId.toString(),
				title: detail.title ?? '',
				description: detail.description ?? '',
				tagsDisplayNames: detail.tagsDisplayNames ?? [],
				fileSize: detail.fileSize ?? 0,
				timeAddedToUserList: detail.timeAddedToUserList ?? 0,
				timeCreated: detail.timeCreated ?? 0,
				timeUpdated: detail.timeUpdated ?? 0,
				previewURL: detail.previewURL ?? '',
				steamIDOwner: detail.steamIDOwner.toString(),
				authorName: personaNames.get(detail.steamIDOwner.toString()) ?? null,
				children: (detail.children ?? []).map((childId) => childId.toString()),
				result: detail.result,
				visibility: detail.visibility ?? 0
			}))
			.sort((left, right) => (BigInt(left.workshopID) < BigInt(right.workshopID) ? -1 : 1));

		writeOutput({ items });
		process.exit(0);
	} catch (error) {
		writeOutput({ error: error instanceof Error ? error.message : String(error) });
		process.exit(1);
	}
})();
`;

fs.mkdirSync(workerDir, { recursive: true });
fs.writeFileSync(workerPath, workerScript);
if (fs.existsSync(outputPath)) {
	fs.rmSync(outputPath, { force: true });
}

try {
	const result = spawnSync(electronBinary, [workerPath], {
		cwd: repoRoot,
		env: {
			...process.env,
			NODE_PATH: [releaseAppNodeModulesPath, process.env.NODE_PATH].filter(Boolean).join(path.delimiter),
			NODE_OPTIONS: '--import=vite-plus/register'
		},
		stdio: 'pipe',
		encoding: 'utf8',
		timeout: 600_000
	});

	if (result.error) {
		throw result.error;
	}
	if (!fs.existsSync(outputPath)) {
		throw new Error(
			fenceMessage(
				'Workshop snapshot generation produced no output',
				`the Steamworks worker exited with code ${result.status} without writing its output file (stderr: ${result.stderr?.trim().slice(0, 500) || '<empty>'})`,
				'start Steam, sign in, then rerun `pnpm run ship:workshop-data`'
			)
		);
	}

	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- reads the JSON output file written by the Steamworks worker generated by this same script; error/items are validated before use below.
	const output = JSON.parse(fs.readFileSync(outputPath, 'utf8')) as {
		error?: string;
		items?: Array<{
			workshopID: string;
			authorName: string | null;
			manifest?: string | null;
		}>;
	};
	if (output.error) {
		throw new Error(
			fenceMessage('Workshop snapshot generation failed', output.error, 'start Steam, sign in, then rerun `pnpm run ship:workshop-data`')
		);
	}
	if (!Array.isArray(output.items) || output.items.length === 0) {
		throw new Error(
			fenceMessage(
				'Workshop snapshot generation returned no items',
				'the Steamworks query for TerraTech mods came back empty',
				'check Steam is signed in, then rerun `pnpm run ship:workshop-data`'
			)
		);
	}

	const itemsById = new Map<string, (typeof output.items)[number]>();
	for (const item of output.items) {
		if (!/^\d+$/.test(item.workshopID)) {
			throw new Error(
				fenceMessage('Workshop snapshot item has an invalid workshop ID', item.workshopID, 'rerun `pnpm run ship:workshop-data`')
			);
		}
		itemsById.set(item.workshopID, item);
	}
	// oxlint-disable-next-line unicorn/no-array-sort -- the spread just created this array for the snapshot, and the ES2022 lib has no toSorted typing.
	const items = [...itemsById.values()].sort((left, right) => (BigInt(left.workshopID) < BigInt(right.workshopID) ? -1 : 1));

	// Fill content manifests from the keyless Web API: hcontent_file is the
	// same 64-bit GID as the local acf manifest, so every item gets an exact
	// version identity without subscribing to anything. Best-effort: on
	// failure the worker's acf manifest (or null) is kept.
	try {
		const manifestById = new Map<string, string>();
		for (let start = 0; start < items.length; start += 50) {
			const chunk = items.slice(start, start + 50);
			const params = new URLSearchParams({
				appid: String(expectedAppId),
				itemcount: String(chunk.length)
			});
			chunk.forEach((item, index) => params.set(`publishedfileids[${index}]`, item.workshopID));
			// oxlint-disable-next-line no-await-in-loop -- Steam Web API pages are fetched sequentially in chunks of 50 to pace requests against rate limits.
			const response = await fetch('https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/', {
				method: 'POST',
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				body: params
			});
			if (!response.ok) {
				throw new Error(`HTTP ${response.status}`);
			}
			// oxlint-disable-next-line no-await-in-loop, typescript/no-unsafe-type-assertion -- sequential for the same rate-paced paging as the fetch above; asserts the Steam Web API response boundary, and failures fall back to acf manifests in the catch below.
			const responseJson = (await response.json()) as {
				response?: {
					publishedfiledetails?: Array<{
						publishedfileid: number | string;
						hcontent_file?: string;
					}>;
				};
			};
			const details = responseJson.response?.publishedfiledetails ?? [];
			for (const detail of details) {
				if (detail.hcontent_file) {
					manifestById.set(String(detail.publishedfileid), detail.hcontent_file);
				}
			}
		}
		for (const item of items) {
			item.manifest = manifestById.get(item.workshopID) ?? item.manifest ?? null;
		}
	} catch (error) {
		console.warn(
			fenceMessage(
				'Workshop snapshot manifests could not be completed from the Web API',
				error instanceof Error ? error.message : String(error),
				'snapshot entries keep their acf manifests where available'
			)
		);
	}

	const snapshot = {
		version: 1,
		generatedAt: new Date().toISOString(),
		appId: expectedAppId,
		items
	};
	fs.writeFileSync(snapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`);

	const namedAuthors = items.filter((item) => item.authorName).length;
	console.log(
		fenceMessage(
			`Wrote workshop snapshot with ${items.length} items to src/main/workshop-snapshot.json`,
			`${namedAuthors} items have a resolved author name`,
			'commit the snapshot file with your next change'
		)
	);
} finally {
	cleanup();
}
