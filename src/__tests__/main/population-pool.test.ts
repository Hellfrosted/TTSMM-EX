import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	addStablePopulationEntry,
	createWorkshopPopulationRequest,
	disablePopulationEntry,
	getDisabledPopulationPath,
	readWorkshopPopulationRequests,
	restorePopulationEntry,
	scanPopulationPool
} from '../../main/population-pool';
import type { SteamUGCDetails } from '../../main/steamworks';
import Steamworks from '../../main/steamworks';

let tempDir = '';

function writeRawTech(localDir: string, fileName: string, content = '{"blocks":[]}') {
	const tacPath = path.join(localDir, 'TACtical_AI', 'Raw Techs', 'Enemies', 'eLocal');
	fs.mkdirSync(tacPath, { recursive: true });
	const filePath = path.join(tacPath, fileName);
	fs.writeFileSync(filePath, content);
	return filePath;
}

beforeEach(() => {
	tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsmm-population-pool-'));
});

afterEach(() => {
	vi.restoreAllMocks();
	fs.rmSync(tempDir, { recursive: true, force: true });
});

it('preserves corrupt Workshop request data and reports the read error', () => {
	const requestPath = path.join(tempDir, 'population-pool-workshop-requests.json');
	fs.writeFileSync(requestPath, '{invalid');
	expect(() => readWorkshopPopulationRequests(tempDir)).toThrow();
	expect(fs.readFileSync(requestPath, 'utf8')).toBe('{invalid');
});

function createWorkshopDetails(overrides: Partial<SteamUGCDetails>): SteamUGCDetails {
	return {
		acceptForUse: true,
		banned: false,
		tagsTruncated: false,
		fileType: 0,
		result: 1,
		visibility: 0,
		score: 0,
		file: '',
		fileName: '',
		fileSize: 0,
		previewURL: '',
		previewFile: '',
		previewFileSize: 0,
		steamIDOwner: '1',
		consumerAppID: 285920,
		creatorAppID: 285920,
		publishedFileId: 1n,
		title: 'Workshop Tech',
		description: '',
		URL: '',
		timeAddedToUserList: 0,
		timeCreated: 0,
		timeUpdated: 0,
		votesDown: 0,
		votesUp: 0,
		metadata: '',
		tags: [],
		tagsDisplayNames: ['Techs'],
		...overrides
	};
}

describe('population pool scanner', () => {
	it('scans compatible active RawTech files and skips invalid active files', async () => {
		const localDir = path.join(tempDir, 'local');
		writeRawTech(localDir, 'Scout.rawtech');
		writeRawTech(localDir, 'Empty.rawtech', '   ');
		fs.writeFileSync(path.join(path.dirname(writeRawTech(localDir, 'Readme.rawtech')), 'not-a-tech.txt'), 'ignored');

		const result = await scanPopulationPool(tempDir, { localDir });

		expect(result.rows.map((row) => [row.name, row.source, row.compatibility]).sort()).toEqual([
			['Readme', 'active', 'compatible'],
			['Scout', 'active', 'compatible']
		]);
		expect(result.pathStatuses.find((status) => status.key === 'tacLocalPopulation')?.state).toBe('manual');
	});

	it('reports an unreadable population folder without losing other scan results', async () => {
		const localDir = path.join(tempDir, 'local');
		const activePath = writeRawTech(localDir, 'Scout.rawtech');
		const disabledPath = getDisabledPopulationPath(path.dirname(activePath));
		fs.mkdirSync(disabledPath, { recursive: true });
		fs.writeFileSync(path.join(disabledPath, 'Other.rawtech'), '{"blocks":[]}');
		const originalReaddir = fs.readdirSync;
		vi.spyOn(fs, 'readdirSync').mockImplementation(((folder, options) => {
			if (folder === path.dirname(activePath)) throw new Error('access denied');
			return originalReaddir(folder, options as never);
		}) as typeof fs.readdirSync);
		const result = await scanPopulationPool(tempDir, { localDir });
		expect(result.warnings).toContain('Could not read Active Population Entry folder.');
		expect(result.rows).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Other', source: 'disabled' })]));
	});

	it('retains local rows when the Workshop request file is corrupt', async () => {
		const localDir = path.join(tempDir, 'local');
		writeRawTech(localDir, 'Scout.rawtech');
		fs.writeFileSync(path.join(tempDir, 'population-pool-workshop-requests.json'), '{invalid');
		const result = await scanPopulationPool(tempDir, { localDir });
		expect(result.warnings).toContain('Could not read Workshop Population Requests.');
		expect(result.rows).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Scout', source: 'active' })]));
	});

	it('moves active entries to disabled storage and restores them without deleting RawTech data', async () => {
		const localDir = path.join(tempDir, 'local');
		const workshopRoot = path.join(tempDir, 'workshop');
		fs.mkdirSync(workshopRoot, { recursive: true });
		const activePath = writeRawTech(localDir, 'Recoverable.rawtech');
		const activeScan = await scanPopulationPool(tempDir, { localDir });
		const activeRow = activeScan.rows.find((row) => row.path === activePath);

		const disabledResult = await disablePopulationEntry(tempDir, {
			row: activeRow!,
			localDir,
			confirmedWhileGameRunning: true,
			scanRequest: { localDir, workshopRoot }
		});
		const disabledRow = disabledResult.rows.find((row) => row.source === 'disabled');
		expect(disabledRow?.name).toBe('Recoverable');
		expect(disabledResult.pathStatuses.find((status) => status.key === 'workshopContent')?.state).toBe('manual');
		expect(fs.existsSync(path.join(getDisabledPopulationPath(path.dirname(activePath)), 'Recoverable.rawtech'))).toBe(true);

		const restoredResult = await restorePopulationEntry(tempDir, {
			row: disabledRow!,
			localDir,
			confirmedWhileGameRunning: true,
			scanRequest: { localDir, workshopRoot }
		});
		expect(restoredResult.rows.some((row) => row.source === 'active' && row.name === 'Recoverable')).toBe(true);
	});

	it('blocks file operations until the running-game write guard is confirmed', async () => {
		const localDir = path.join(tempDir, 'local');
		const activePath = writeRawTech(localDir, 'Guarded.rawtech');
		const activeScan = await scanPopulationPool(tempDir, { localDir });
		const activeRow = activeScan.rows.find((row) => row.path === activePath);

		await expect(disablePopulationEntry(tempDir, { row: activeRow!, localDir })).rejects.toThrow(
			'Population Pool writes require running-game guard confirmation.'
		);
		await expect(addStablePopulationEntry(tempDir, { row: activeRow!, localDir })).rejects.toThrow(
			'Population Pool writes require running-game guard confirmation.'
		);
		await expect(
			disablePopulationEntry(tempDir, { row: activeRow!, localDir, confirmedWhileGameRunning: 'false' as never })
		).rejects.toThrow('Population Pool writes require running-game guard confirmation.');
	});

	it('rejects paths and filenames outside the scanned population folders', async () => {
		const localDir = path.join(tempDir, 'local');
		const activePath = writeRawTech(localDir, 'Allowed.rawtech');
		const outsidePath = path.join(tempDir, 'Outside.rawtech');
		fs.writeFileSync(outsidePath, '{"blocks":[]}');
		const activeRow = (await scanPopulationPool(tempDir, { localDir })).rows.find((row) => row.path === activePath)!;
		await expect(
			disablePopulationEntry(tempDir, {
				row: { ...activeRow, path: outsidePath },
				localDir,
				confirmedWhileGameRunning: true
			})
		).rejects.toThrow('outside its expected folder');
		await expect(
			disablePopulationEntry(tempDir, {
				row: { ...activeRow, fileName: '../Outside.rawtech' },
				localDir,
				confirmedWhileGameRunning: true
			})
		).rejects.toThrow('filename must not contain a path');
		expect(fs.existsSync(activePath)).toBe(true);
		expect(fs.existsSync(outsidePath)).toBe(true);
		await expect(
			addStablePopulationEntry(tempDir, {
				row: { ...activeRow, source: 'saved-candidate', path: outsidePath },
				localDir,
				confirmedWhileGameRunning: true
			})
		).rejects.toThrow();
	});

	it('adds a scanned saved snapshot to the active population folder', async () => {
		const localDir = path.join(tempDir, 'local');
		writeRawTech(localDir, 'Existing.rawtech');
		const snapshotDir = path.join(localDir, 'Snapshots', 'Candidate');
		fs.mkdirSync(snapshotDir, { recursive: true });
		fs.writeFileSync(path.join(snapshotDir, 'Candidate.rawtech'), '{"blocks":[]}');
		const savedRow = (await scanPopulationPool(tempDir, { localDir })).rows.find((row) => row.source === 'saved-candidate')!;
		const result = await addStablePopulationEntry(tempDir, { row: savedRow, localDir, confirmedWhileGameRunning: true });
		expect(result.rows.some((row) => row.source === 'active' && row.name === 'Candidate')).toBe(true);
	});

	it('preserves existing entries when repeated adds share a timestamp', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
		try {
			const localDir = path.join(tempDir, 'local');
			const activePath = writeRawTech(localDir, 'Candidate.rawtech', '{"version":1}');
			const snapshotDir = path.join(localDir, 'Snapshots', 'Candidate');
			fs.mkdirSync(snapshotDir, { recursive: true });
			const sourcePath = path.join(snapshotDir, 'Candidate.rawtech');
			fs.writeFileSync(sourcePath, '{"version":2}');
			const savedRow = (await scanPopulationPool(tempDir, { localDir })).rows.find((row) => row.source === 'saved-candidate')!;
			await addStablePopulationEntry(tempDir, { row: savedRow, localDir, confirmedWhileGameRunning: true });
			fs.writeFileSync(sourcePath, '{"version":3}');
			await addStablePopulationEntry(tempDir, { row: savedRow, localDir, confirmedWhileGameRunning: true });
			const contents = fs
				.readdirSync(path.dirname(activePath))
				.map((name) => fs.readFileSync(path.join(path.dirname(activePath), name), 'utf8'));
			expect(contents.sort()).toEqual(['{"version":1}', '{"version":2}', '{"version":3}']);
		} finally {
			vi.useRealTimers();
		}
	});

	it('reports blocked stable operations when the TAC Local Population Folder is missing', async () => {
		const sourcePath = path.join(tempDir, 'Candidate.rawtech');
		fs.writeFileSync(sourcePath, '{"blocks":[]}');

		await expect(
			addStablePopulationEntry(tempDir, {
				row: {
					id: 'saved:candidate',
					name: 'Candidate',
					source: 'saved-candidate',
					sourceLabel: 'Saved Tech Candidate',
					status: 'Candidate only',
					compatibility: 'compatible',
					compatibilityLabel: 'TAC-Compatible Population Entry data available',
					path: sourcePath,
					fileName: 'Candidate.rawtech',
					canStableAdd: true,
					canDisable: false,
					canRestore: false,
					canRequestWorkshopAdd: false
				},
				localDir: path.join(tempDir, 'missing-local'),
				confirmedWhileGameRunning: true
			})
		).rejects.toThrow('Missing TAC Local Population Folder.');
	});

	it('persists Workshop Population Requests outside the TAC local population folder', async () => {
		const localDir = path.join(tempDir, 'local');
		const tacPath = path.dirname(writeRawTech(localDir, 'Existing.rawtech'));

		const result = await createWorkshopPopulationRequest(tempDir, {
			row: {
				id: 'workshop:123',
				name: 'Steam Tank',
				source: 'workshop-candidate',
				sourceLabel: 'Workshop Tech Candidate',
				status: 'Workshop Tech Candidate',
				compatibility: 'candidate',
				compatibilityLabel: 'Candidate only',
				workshopId: '123',
				canStableAdd: false,
				canDisable: false,
				canRestore: false,
				canRequestWorkshopAdd: true
			},
			scanRequest: { localDir }
		});

		expect(readWorkshopPopulationRequests(tempDir)).toMatchObject([{ workshopId: '123', title: 'Steam Tank' }]);
		expect(result.pathStatuses.find((status) => status.key === 'tacLocalPopulation')?.state).toBe('manual');
		expect(fs.readdirSync(tacPath)).toEqual(['Existing.rawtech']);
	});

	it('keeps saved snapshots as candidates while enabling stable add only when RawTech data exists', async () => {
		const localDir = path.join(tempDir, 'local');
		const snapshots = path.join(localDir, 'Snapshots');
		fs.mkdirSync(path.join(snapshots, 'Plain Snapshot'), { recursive: true });
		fs.mkdirSync(path.join(snapshots, 'RawTech Snapshot'), { recursive: true });
		fs.writeFileSync(path.join(snapshots, 'RawTech Snapshot', 'Candidate.rawtech'), '{"blocks":[]}');

		const result = await scanPopulationPool(tempDir, { localDir });
		const savedRows = result.rows.filter((row) => row.source === 'saved-candidate');

		expect(savedRows.map((row) => [row.name, row.canStableAdd, row.compatibility]).sort()).toEqual([
			['Plain Snapshot', false, 'unavailable'],
			['RawTech Snapshot', true, 'compatible']
		]);
	});

	it('loads subscribed Workshop Techs without a local Workshop folder and excludes Mods', async () => {
		const ugcGetUserItems = vi.spyOn(Steamworks, 'ugcGetUserItems').mockImplementation((props) => {
			expect(props.options?.required_tag).toBe('Techs');
			props.success_callback({
				totalItems: 2,
				numReturned: 2,
				items: [
					createWorkshopDetails({ publishedFileId: 101n, title: 'Usable Tech', tagsDisplayNames: ['Techs', 'GSO'] }),
					createWorkshopDetails({ publishedFileId: 202n, title: 'Mod Pack', tagsDisplayNames: ['Techs', 'Mods'] })
				]
			});
		});

		const result = await scanPopulationPool(tempDir, {});

		expect(ugcGetUserItems).toHaveBeenCalledTimes(1);
		expect(result.rows.filter((row) => row.source === 'workshop-candidate')).toMatchObject([
			{
				name: 'Usable Tech',
				workshopId: '101',
				canRequestWorkshopAdd: true,
				compatibility: 'candidate'
			}
		]);
		expect(result.warnings).toContain('Skipped Workshop item 202 because it is tagged Mods.');
	});

	it('warns when Steam returns an incomplete Workshop page', async () => {
		vi.spyOn(Steamworks, 'ugcGetUserItems').mockImplementation((props) => {
			props.success_callback({ totalItems: 5, numReturned: 0, items: [] });
		});
		const result = await scanPopulationPool(tempDir, {});
		expect(result.warnings).toContain('Workshop Tech Candidate discovery returned incomplete results.');
	});

	it('bounds the total Workshop discovery time across pages', async () => {
		vi.useFakeTimers();
		try {
			let finishPending!: () => void;
			const query = vi.spyOn(Steamworks, 'ugcGetUserItems').mockImplementation((props) => {
				if (props.options?.page_num === 1) {
					setTimeout(() => props.success_callback({ totalItems: 2, numReturned: 1, items: [createWorkshopDetails({})] }), 20_000);
				} else {
					finishPending = () => props.success_callback({ totalItems: 0, numReturned: 0, items: [] });
				}
			});
			const scan = scanPopulationPool(tempDir, {});
			await vi.advanceTimersByTimeAsync(30_000);
			expect((await scan).warnings).toContain('Workshop Tech Candidate discovery is unavailable.');
			expect(query).toHaveBeenCalledTimes(2);
			// The timed-out page's late callback must not disturb the next scan.
			finishPending();
			query.mockImplementation((props) => props.success_callback({ totalItems: 0, numReturned: 0, items: [] }));
			await scanPopulationPool(tempDir, {});
			expect(query).toHaveBeenCalledTimes(3);
		} finally {
			vi.useRealTimers();
		}
	});

	it('recovers Workshop discovery on later scans when a native query never completes', async () => {
		vi.useFakeTimers();
		try {
			let answerImmediately = false;
			const query = vi.spyOn(Steamworks, 'ugcGetUserItems').mockImplementation((props) => {
				if (!answerImmediately) {
					return;
				}
				props.success_callback({
					totalItems: 1,
					numReturned: 1,
					items: [createWorkshopDetails({ publishedFileId: 101n, title: 'Recovered Tech' })]
				});
			});
			const initial = scanPopulationPool(tempDir, {});
			await vi.advanceTimersByTimeAsync(30_000);
			expect((await initial).warnings).toContain('Workshop Tech Candidate discovery is unavailable.');
			expect(query).toHaveBeenCalledTimes(1);
			answerImmediately = true;
			const recovered = await scanPopulationPool(tempDir, {});
			expect(query).toHaveBeenCalledTimes(2);
			expect(recovered.rows.filter((row) => row.source === 'workshop-candidate')).toMatchObject([
				{ workshopId: '101', name: 'Recovered Tech' }
			]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('ignores a late callback from a timed-out query so it cannot clear a newer pending query', async () => {
		vi.useFakeTimers();
		try {
			let answerImmediately = false;
			const finishers: Array<() => void> = [];
			const query = vi.spyOn(Steamworks, 'ugcGetUserItems').mockImplementation((props) => {
				if (answerImmediately) {
					props.success_callback({ totalItems: 0, numReturned: 0, items: [] });
					return;
				}
				finishers.push(() => props.success_callback({ totalItems: 0, numReturned: 0, items: [] }));
			});
			vi.spyOn(Steamworks, 'getSubscribedItems').mockReturnValue([101n]);
			vi.stubGlobal(
				'fetch',
				vi.fn().mockImplementation(
					() =>
						new Response(
							JSON.stringify({
								response: {
									publishedfiledetails: [
										{ result: 1, publishedfileid: '101', consumer_app_id: 285920, title: 'Fallback Tech', tags: [{ tag: 'Techs' }] }
									]
								}
							}),
							{ status: 200 }
						)
				)
			);
			const first = scanPopulationPool(tempDir, {});
			await vi.advanceTimersByTimeAsync(30_000);
			expect((await first).warnings).toContain('Workshop Tech Candidate discovery is unavailable.');
			expect(query).toHaveBeenCalledTimes(1);
			const second = scanPopulationPool(tempDir, {});
			expect(query).toHaveBeenCalledTimes(2);
			finishers[0]!();
			const third = await scanPopulationPool(tempDir, {});
			expect(query).toHaveBeenCalledTimes(2);
			expect(third.rows.filter((row) => row.source === 'workshop-candidate')).toMatchObject([{ workshopId: '101', name: 'Fallback Tech' }]);
			await vi.advanceTimersByTimeAsync(30_000);
			expect((await second).warnings).toContain('Workshop Tech Candidate discovery is unavailable.');
			answerImmediately = true;
			await scanPopulationPool(tempDir, {});
			expect(query).toHaveBeenCalledTimes(3);
		} finally {
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});
});
