// @vitest-environment node

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { copyGreenworksRuntime } from '../../../scripts/lib/greenworks-runtime';
import { BLOCK_LOOKUP_INDEX_VERSION } from '../../../src/shared/block-lookup';

interface BlockLookupHelpOutput {
	userDataDir: string;
	rows: Array<{ blockName: string; [key: string]: unknown }>;
	stats: { blocks: number; sources: number; builtAt?: string } | null;
}

function runHelpBlockLookup(args: string[]) {
	return spawnSync(process.execPath, ['--import=tsx', './scripts/help.ts', 'block-lookup', ...args], {
		cwd: process.cwd(),
		encoding: 'utf8'
	});
}

// Minimal v7 persisted index fixture, shaped like BlockLookupSearch.test.ts:
// one valid source plus malformed sibling entries that are dropped on read.
function writeBlockLookupIndexFixture(userDataDir: string) {
	fs.mkdirSync(userDataDir, { recursive: true });
	fs.writeFileSync(
		path.join(userDataDir, 'block-lookup-index.json'),
		JSON.stringify(
			{
				version: BLOCK_LOOKUP_INDEX_VERSION,
				builtAt: '2026-04-26T00:00:00.000Z',
				renderedPreviewsEnabled: true,
				sources: [
					{
						sourcePath: path.normalize('/mods/valid.json'),
						workshopId: 'core',
						modTitle: 'Core',
						sourceKind: 'json',
						size: 10,
						mtimeMs: 20
					},
					{
						sourcePath: path.normalize('/mods/bad.json'),
						workshopId: 'core',
						modTitle: 'Core',
						sourceKind: 'invalid',
						size: 10,
						mtimeMs: 20
					}
				],
				records: [
					{
						blockId: '1',
						blockName: 'Cab',
						fallbackAlias: 'Cab(Core)',
						fallbackSpawnCommand: 'SpawnBlock Cab(Core)',
						internalName: 'Cab',
						modTitle: 'Core',
						preferredAlias: 'Cab(Core)',
						sourceKind: 'json',
						sourcePath: path.normalize('/mods/valid.json'),
						spawnCommand: 'SpawnBlock Cab(Core)',
						workshopId: 'core'
					},
					{
						blockId: 'alpha',
						blockName: 'Alpha Cab',
						fallbackAlias: 'Alpha_Cab(Core)',
						fallbackSpawnCommand: 'SpawnBlock Alpha_Cab(Core)',
						internalName: 'AlphaCab',
						modTitle: 'Core',
						preferredAlias: 'Alpha_Cab(Core)',
						renderedPreview: {
							cacheRelativePath: 'bundle/alpha-cab.png',
							height: 64,
							width: 96
						},
						sourceKind: 'json',
						sourcePath: path.normalize('/mods/valid.json'),
						spawnCommand: 'SpawnBlock Alpha_Cab(Core)',
						workshopId: 'core'
					},
					{
						blockId: 2,
						blockName: 'Bad Cab',
						internalName: 'BadCab',
						modTitle: 'Core',
						sourceKind: 'json'
					}
				]
			},
			null,
			2
		),
		'utf8'
	);
}

interface PackageManifest {
	scripts?: Record<string, string>;
}

function expectPnpmRunReferencesToExist(scripts: Record<string, string>) {
	for (const [scriptName, command] of Object.entries(scripts)) {
		for (const match of command.matchAll(/\bpnpm run ([A-Za-z0-9:_-]+)/g)) {
			const referencedScriptName = match[1];
			expect(scripts[referencedScriptName], `${scriptName} references missing script ${referencedScriptName}`).toBeDefined();
		}
	}
}

function readPackageManifest(...manifestPath: string[]): PackageManifest {
	const resolvedManifestPath =
		manifestPath.length > 0 ? path.join(process.cwd(), ...manifestPath) : path.join(process.cwd(), 'package.json');
	return JSON.parse(fs.readFileSync(resolvedManifestPath, 'utf8')) as PackageManifest;
}

describe('package scripts', () => {
	it('runs Vite through repo-owned Electron build and dev scripts', () => {
		const packageJson = readPackageManifest();

		expectPnpmRunReferencesToExist(packageJson.scripts ?? {});
	});

	it('uses the same colon naming in the release app helper scripts', () => {
		const packageJson = readPackageManifest('release', 'app', 'package.json');

		expectPnpmRunReferencesToExist(packageJson.scripts ?? {});
	});

	it('lists only source-owned package scripts in help output', () => {
		const output = execFileSync(process.execPath, ['--import=tsx', './scripts/help.ts'], {
			cwd: process.cwd(),
			encoding: 'utf8'
		});

		expect(output).toContain('package.json (terratech-steam-mod-manager-ex)');
		expect(output).toContain('release/app/package.json (terratech-steam-mod-manager-ex)');
		expect(output).not.toContain('release/package-app/package.json');
		expect(output).not.toContain('release/build/');
	});

	it('projects block-lookup search and stats as JSON without rendered preview image urls', () => {
		const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsmm-help-block-lookup-'));
		try {
			const userDataDir = path.join(tempDir, 'userData');
			writeBlockLookupIndexFixture(userDataDir);

			const search = runHelpBlockLookup(['search', 'cab', `--user-data-dir=${userDataDir}`]);
			expect(search.status, search.stderr).toBe(0);
			const searchOutput = JSON.parse(search.stdout) as BlockLookupHelpOutput;
			expect(searchOutput.userDataDir).toBe(path.resolve(userDataDir));
			expect(searchOutput.rows.map((row) => row.blockName)).toEqual(['Cab', 'Alpha Cab']);
			for (const row of searchOutput.rows) {
				expect(row).not.toHaveProperty('renderedPreview');
			}
			expect(search.stdout).not.toContain('imageUrl');
			expect(search.stdout).not.toContain('image://');
			expect(searchOutput.stats).toMatchObject({
				blocks: 2,
				sources: 1,
				builtAt: '2026-04-26T00:00:00.000Z'
			});

			const stats = runHelpBlockLookup(['stats', `--user-data-dir=${userDataDir}`]);
			expect(stats.status, stats.stderr).toBe(0);
			const statsOutput = JSON.parse(stats.stdout) as BlockLookupHelpOutput;
			expect(statsOutput.rows).toEqual([]);
			expect(statsOutput.stats).toMatchObject({ blocks: 2, sources: 1 });

			const missing = runHelpBlockLookup(['stats', `--user-data-dir=${path.join(tempDir, 'missing')}`]);
			expect(missing.status, missing.stderr).toBe(0);
			const missingOutput = JSON.parse(missing.stdout) as BlockLookupHelpOutput;
			expect(missingOutput.rows).toEqual([]);
			expect(missingOutput.stats).toBeNull();
		} finally {
			fs.rmSync(tempDir, { recursive: true, force: true });
		}
	}, 30_000);

	it('rejects invalid block-lookup search input with exit 2', () => {
		const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsmm-help-block-lookup-invalid-'));
		try {
			const invalidArgSets = [
				['search', 'cab', '--limit', '0', `--user-data-dir=${tempDir}`],
				['search', 'cab', '--limit', '1001', `--user-data-dir=${tempDir}`],
				['search', 'a'.repeat(1001), `--user-data-dir=${tempDir}`]
			];

			for (const args of invalidArgSets) {
				const result = runHelpBlockLookup(args);
				expect(result.status).toBe(2);
				expect(result.stdout).toBe('');
				expect(result.stderr).toContain('block-lookup-search');
			}
		} finally {
			fs.rmSync(tempDir, { recursive: true, force: true });
		}
	}, 30_000);

	it('copies the required Greenworks runtime files into a sanitized package directory', () => {
		const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsmm-greenworks-runtime-'));
		try {
			const sourcePath = path.join(tempDir, 'source');
			const targetPath = path.join(tempDir, 'target');
			fs.mkdirSync(sourcePath, { recursive: true });
			fs.writeFileSync(
				path.join(sourcePath, 'package.json'),
				`${JSON.stringify(
					{
						name: 'greenworks',
						version: '1.0.0',
						dependencies: { nan: '1.0.0' },
						devDependencies: { typescript: '1.0.0' },
						gypfile: true,
						scripts: { install: 'node-gyp rebuild' }
					},
					null,
					2
				)}\n`
			);
			const expectedRuntimeFiles = ['greenworks.js', 'lib/greenworks-win64.node', 'lib/steam_api64.dll', 'lib/sdkencryptedappticket64.dll'];
			for (const runtimeFile of expectedRuntimeFiles) {
				const runtimePath = path.join(sourcePath, runtimeFile);
				fs.mkdirSync(path.dirname(runtimePath), { recursive: true });
				fs.writeFileSync(runtimePath, runtimeFile);
			}

			copyGreenworksRuntime(sourcePath, targetPath, 'win32');

			for (const runtimeFile of expectedRuntimeFiles) {
				expect(fs.readFileSync(path.join(targetPath, runtimeFile), 'utf8')).toBe(runtimeFile);
			}
			expect(JSON.parse(fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8'))).toEqual({
				name: 'greenworks',
				version: '1.0.0'
			});
		} finally {
			fs.rmSync(tempDir, { recursive: true, force: true });
		}
	});

	it('stages the Linux Greenworks runtime without Windows binaries', () => {
		const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsmm-greenworks-linux-'));
		try {
			const source = path.join(tempDir, 'source');
			const target = path.join(tempDir, 'target');
			fs.mkdirSync(path.join(source, 'lib'), { recursive: true });
			fs.writeFileSync(path.join(source, 'package.json'), '{}');
			for (const file of ['greenworks.js', 'lib/greenworks-linux64.node', 'lib/libsteam_api.so', 'lib/libsdkencryptedappticket.so']) {
				fs.writeFileSync(path.join(source, file), file);
			}
			fs.writeFileSync(path.join(source, 'lib', 'greenworks-win64.node'), 'windows');
			copyGreenworksRuntime(source, target, 'linux');
			expect(fs.existsSync(path.join(target, 'lib', 'greenworks-linux64.node'))).toBe(true);
			expect(fs.existsSync(path.join(target, 'lib', 'greenworks-win64.node'))).toBe(false);
		} finally {
			fs.rmSync(tempDir, { recursive: true, force: true });
		}
	});
});
