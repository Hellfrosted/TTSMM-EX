import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { releaseAppPath, repoRoot } from './lib/paths';

type IncrementType = 'patch' | 'minor' | 'major';

const supportedIncrementTypes = new Set<string>(['patch', 'minor', 'major']);

function isIncrementType(value: string): value is IncrementType {
	return supportedIncrementTypes.has(value);
}

const printUsage = () => {
	console.log(`Usage:
  pnpm run version:bump -- patch
  pnpm run version:bump -- minor
  pnpm run version:bump -- major`);
};

const git = (args: string[]) => {
	execFileSync('git', args, {
		cwd: repoRoot,
		stdio: 'inherit'
	});
};

const versionPattern = /^(\d+)\.(\d+)\.(\d+)$/;

function readManifestVersion(manifestPath: string): string {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- parses a repo-owned package.json authored in this repo; the version field is validated by the pattern check below.
	const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { version?: unknown };
	if (typeof manifest.version !== 'string' || !versionPattern.test(manifest.version)) {
		throw new Error(`Expected a plain x.y.z version in ${manifestPath}, got ${JSON.stringify(manifest.version)}`);
	}
	return manifest.version;
}

function bumpVersion(currentVersion: string, incrementType: IncrementType): string {
	const match = versionPattern.exec(currentVersion);
	if (!match) {
		throw new Error(`Expected a plain x.y.z version, got ${currentVersion}`);
	}
	const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
	if (incrementType === 'major') {
		return `${major + 1}.0.0`;
	}
	if (incrementType === 'minor') {
		return `${major}.${minor + 1}.0`;
	}
	return `${major}.${minor}.${patch + 1}`;
}

function writeManifestVersion(manifestPath: string, version: string): void {
	// Rewrite only the version field so the manifest keeps its existing
	// formatting, key order, and line endings byte for byte.
	const source = fs.readFileSync(manifestPath, 'utf8');
	const updated = source.replace(/"version"\s*:\s*"[^"]*"/, `"version": "${version}"`);
	if (updated === source) {
		throw new Error(`Expected to find a version field in ${manifestPath}`);
	}
	fs.writeFileSync(manifestPath, updated);
}

const cliArgs = process.argv.slice(2);

if (cliArgs.includes('--help')) {
	printUsage();
	process.exit(0);
}

const [incrementType] = cliArgs;

if (!incrementType || !isIncrementType(incrementType)) {
	throw new Error(`Increment type must be one of: ${Array.from(supportedIncrementTypes).join(', ')}`);
}

// Both manifests are bumped directly instead of via `pnpm version`: pnpm
// refuses to bump the nested manifest once the root bump has dirtied the
// working tree, which made the second call always fail mid-bump.
const rootManifestPath = path.join(repoRoot, 'package.json');
const releaseAppManifestPath = path.join(releaseAppPath, 'package.json');
const currentVersion = readManifestVersion(rootManifestPath);
const releaseAppVersion = readManifestVersion(releaseAppManifestPath);
if (releaseAppVersion !== currentVersion) {
	throw new Error(
		`Manifest versions have drifted: root is ${currentVersion}, release/app is ${releaseAppVersion}. Align them before bumping.`
	);
}
const version = bumpVersion(currentVersion, incrementType);
writeManifestVersion(rootManifestPath, version);
writeManifestVersion(releaseAppManifestPath, version);
git(['add', '--', 'package.json', path.join('release', 'app', 'package.json')]);
git(['commit', '-m', `Bump version to v${version}`]);
git(['tag', `v${version}`]);
