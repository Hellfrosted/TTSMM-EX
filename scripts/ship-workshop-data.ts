import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import electronPath from 'electron';
import { releaseAppNodeModulesPath, repoRoot } from './lib/paths';
import { fenceMessage } from './lib/terminal-style';

const electronBinary = electronPath as unknown as string;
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
import path from 'path';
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

		const acfManifests = new Map();
		try {
			const installDir = Steamworks.getAppInstallDir(APP_ID);
			const acfText = fs.readFileSync(path.join(installDir, '..', '..', 'workshop', 'appworkshop_' + APP_ID + '.acf'), 'utf8');
			for (const match of acfText.matchAll(/"(\\d{6,})"\\s*\\{([^}]*)\\}/g)) {
				const manifest = match[2].match(/"manifest"\\s*"(\\d+)"/)?.[1];
				if (manifest) {
					acfManifests.set(match[1], manifest);
				}
			}
		} catch {
			// No local workshop state on this machine; manifests ship as null.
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
		let frontier = [...enumeratedIds];
		while (frontier.length > 0) {
			const missing = frontier.filter((id) => !detailsById.has(id));
			if (missing.length === 0) {
				break;
			}
			for (let index = 0; index < missing.length; index += CHUNK_SIZE) {
				const details = await fetchChunk(missing.slice(index, index + CHUNK_SIZE));
				for (const detail of details) {
					detailsById.set(detail.publishedFileId.toString(), detail);
				}
			}
			const discovered = new Set();
			for (const detail of detailsById.values()) {
				for (const childId of detail.children ?? []) {
					const child = childId.toString();
					if (!detailsById.has(child)) {
						discovered.add(child);
					}
				}
			}
			frontier = [...discovered];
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
				manifest: acfManifests.get(detail.publishedFileId.toString()) ?? null,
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
			NODE_OPTIONS: '--import=tsx'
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

	const output = JSON.parse(fs.readFileSync(outputPath, 'utf8')) as {
		error?: string;
		items?: Array<{ workshopID: string; authorName: string | null }>;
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
	const items = [...itemsById.values()].sort((left, right) => (BigInt(left.workshopID) < BigInt(right.workshopID) ? -1 : 1));
	const snapshot = { version: 1, generatedAt: new Date().toISOString(), appId: expectedAppId, items };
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
