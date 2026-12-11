// @vitest-environment node

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { copyGreenworksRuntime } from '../../../scripts/lib/greenworks-runtime';
import { BLOCK_LOOKUP_INDEX_VERSION } from '../../../src/shared/block-lookup';

interface BlockLookupHelpOutput {
	userDataDir: string;
	rows: Array<{ blockName: string; [key: string]: unknown }>;
	stats: { blocks: number; sources: number; builtAt?: string } | null;
}

function isBlockLookupHelpRow(value: unknown): boolean {
	return typeof value === 'object' && value !== null && typeof Reflect.get(value, 'blockName') === 'string';
}

function hasValidBlockLookupHelpStatsShape(stats: object): boolean {
	const builtAt: unknown = Reflect.get(stats, 'builtAt');
	const builtAtValid = builtAt === undefined || typeof builtAt === 'string';
	return builtAtValid && ['blocks', 'sources'].every((key) => typeof Reflect.get(stats, key) === 'number');
}

function isBlockLookupHelpStats(stats: unknown): boolean {
	if (stats === null) {
		return true;
	}
	if (typeof stats !== 'object') {
		return false;
	}
	return hasValidBlockLookupHelpStatsShape(stats);
}

function hasBlockLookupHelpEnvelope(value: object): boolean {
	return typeof Reflect.get(value, 'userDataDir') === 'string' && Array.isArray(Reflect.get(value, 'rows'));
}

function isBlockLookupHelpOutput(value: unknown): value is BlockLookupHelpOutput {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	if (!hasBlockLookupHelpEnvelope(value)) {
		return false;
	}
	const rows: unknown = Reflect.get(value, 'rows');
	const checks = [Array.isArray(rows) && rows.every(isBlockLookupHelpRow), isBlockLookupHelpStats(Reflect.get(value, 'stats'))];
	return checks.every(Boolean);
}

function parseBlockLookupHelpOutput(stdout: string): BlockLookupHelpOutput {
	const parsed: unknown = JSON.parse(stdout);
	if (!isBlockLookupHelpOutput(parsed)) {
		throw new TypeError('Expected block-lookup help output to match the projected JSON shape.');
	}
	return parsed;
}

function runHelpBlockLookup(args: string[]) {
	return spawnSync(process.execPath, ['--import=vite-plus/register', './scripts/help.ts', 'block-lookup', ...args], {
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

function isStringRecord(value: unknown): value is Record<string, string> {
	return (
		typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every((entry) => typeof entry === 'string')
	);
}

function isPackageManifest(value: unknown): value is PackageManifest {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const scripts: unknown = 'scripts' in value ? Reflect.get(value, 'scripts') : undefined;
	return scripts === undefined || isStringRecord(scripts);
}

function collectMissingPnpmRunReferences(scripts: Record<string, string>) {
	const missing: string[] = [];
	for (const [scriptName, command] of Object.entries(scripts)) {
		for (const match of command.matchAll(/\bpnpm run ([A-Za-z0-9:_-]+)/g)) {
			const referencedScriptName = match[1];
			if (scripts[referencedScriptName] === undefined) {
				missing.push(`${scriptName} references missing script ${referencedScriptName}`);
			}
		}
	}
	return missing;
}

function readPackageManifest(...manifestPath: string[]): PackageManifest {
	const resolvedManifestPath =
		manifestPath.length > 0 ? path.join(process.cwd(), ...manifestPath) : path.join(process.cwd(), 'package.json');
	const parsed: unknown = JSON.parse(fs.readFileSync(resolvedManifestPath, 'utf8'));
	if (!isPackageManifest(parsed)) {
		throw new TypeError(`Expected package manifest at ${resolvedManifestPath} to be a JSON object.`);
	}
	return parsed;
}

describe('package scripts', () => {
	it('runs Vite through repo-owned Electron build and dev scripts', () => {
		const packageJson = readPackageManifest();

		expect(collectMissingPnpmRunReferences(packageJson.scripts ?? {})).toEqual([]);
	});

	it('uses the same colon naming in the release app helper scripts', () => {
		const packageJson = readPackageManifest('release', 'app', 'package.json');

		expect(collectMissingPnpmRunReferences(packageJson.scripts ?? {})).toEqual([]);
	});

	it('lists only source-owned package scripts in help output', () => {
		const output = execFileSync(process.execPath, ['--import=vite-plus/register', './scripts/help.ts'], {
			cwd: process.cwd(),
			encoding: 'utf8'
		});

		// Section headings are the non-indented manifest paths, in order; the
		// parenthesized package name is presentation, not the contract.
		const headings = output
			.split(/\r?\n/)
			.filter((line) => line.length > 0 && !line.startsWith(' ') && line !== 'Available pnpm scripts:')
			.map((line) => line.replace(/ \(.*\)$/, ''));
		expect(headings).toEqual(['package.json', 'release/app/package.json']);

		// Every script from both source-owned manifests is listed for its section.
		for (const scriptName of Object.keys(readPackageManifest().scripts ?? {})) {
			expect(output).toContain(`pnpm run ${scriptName}`);
		}
		for (const scriptName of Object.keys(readPackageManifest('release', 'app', 'package.json').scripts ?? {})) {
			expect(output).toContain(`pnpm --dir release/app run ${scriptName}`);
		}
	});

	it('projects block-lookup search and stats as JSON without rendered preview image urls', () => {
		const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsmm-help-block-lookup-'));
		try {
			const userDataDir = path.join(tempDir, 'userData');
			writeBlockLookupIndexFixture(userDataDir);

			const search = runHelpBlockLookup(['search', 'cab', `--user-data-dir=${userDataDir}`]);
			// oxlint-disable-next-line vitest/valid-expect -- the message argument surfaces the subprocess stderr when the status check fails
			expect(search.status, search.stderr).toBe(0);
			const searchOutput = parseBlockLookupHelpOutput(search.stdout);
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
			// oxlint-disable-next-line vitest/valid-expect -- the message argument surfaces the subprocess stderr when the status check fails
			expect(stats.status, stats.stderr).toBe(0);
			const statsOutput = parseBlockLookupHelpOutput(stats.stdout);
			expect(statsOutput.rows).toEqual([]);
			expect(statsOutput.stats).toMatchObject({ blocks: 2, sources: 1 });

			const missing = runHelpBlockLookup(['stats', `--user-data-dir=${path.join(tempDir, 'missing')}`]);
			// oxlint-disable-next-line vitest/valid-expect -- the message argument surfaces the subprocess stderr when the status check fails
			expect(missing.status, missing.stderr).toBe(0);
			const missingOutput = parseBlockLookupHelpOutput(missing.stdout);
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
