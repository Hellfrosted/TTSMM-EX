import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { copyGreenworksRuntime, formatMissingSteamworksFilesMessage } from './lib/greenworks-runtime';
import { capturePackageManager, runPackageManager } from './lib/package-manager';
import { releaseAppDistPath, releaseBuildPath, repoRoot } from './lib/paths';
import { fenceMessage, terminalStyle } from './lib/terminal-style';

type PublishMode = 'never' | 'onTagOrDraft';

const builderCliPath = path.join(repoRoot, 'node_modules', 'electron-builder', 'cli.js');
const releaseAppPath = path.join(repoRoot, 'release', 'app');
const packageAppPath = path.join(repoRoot, 'release', 'package-app');
const releaseAppWorkspacePath = path.join(releaseAppPath, 'pnpm-workspace.yaml');
const releaseAppGreenworksPath = path.join(releaseAppPath, 'node_modules', 'greenworks');
const supportedPublishModes = new Set<string>(['never', 'onTagOrDraft']);
const isPublishMode = (value: string | undefined): value is PublishMode => value !== undefined && supportedPublishModes.has(value);
const supportedLinuxTargets = new Set(['deb', 'pacman']);

const printUsage = () => {
	console.log(`Usage:
  pnpm run package
  pnpm run publish
  pnpm run package:linux
  pnpm run package:linux -- deb
  pnpm run package:linux -- pacman`);
};

const runElectronBuilder = (args: string[]) => {
	execFileSync(process.execPath, [builderCliPath, ...args], {
		cwd: repoRoot,
		stdio: 'inherit'
	});
};

const linkDirectory = (sourcePath: string, targetPath: string) => {
	fs.rmSync(targetPath, { force: true, recursive: true });
	fs.symlinkSync(sourcePath, targetPath, 'junction');
};

const sanitizePackageAppLock = () => {
	const packageLockPath = path.join(packageAppPath, 'node_modules', '.package-lock.json');
	if (!fs.existsSync(packageLockPath)) {
		return;
	}

	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- parses the staged .package-lock.json produced by this script's own install step; entries are read defensively below.
	const packageLock = JSON.parse(fs.readFileSync(packageLockPath, 'utf8')) as {
		packages?: Record<string, { dependencies?: Record<string, string>; hasInstallScript?: boolean }>;
	};
	const greenworksPackage = packageLock.packages?.['node_modules/greenworks'];
	if (greenworksPackage) {
		delete greenworksPackage.dependencies;
		delete greenworksPackage.hasInstallScript;
	}
	delete packageLock.packages?.['node_modules/nan'];
	fs.writeFileSync(packageLockPath, `${JSON.stringify(packageLock, null, 2)}\n`);
};

const ensureReleaseAppDependencies = () => {
	if (fs.existsSync(path.join(releaseAppPath, 'node_modules'))) {
		return;
	}

	runPackageManager(['--dir', 'release/app', 'install', '--ignore-scripts']);
};

const assertSteamworksNativeDepsReady = () => {
	ensureReleaseAppDependencies();
	if (!fs.existsSync(path.join(releaseAppGreenworksPath, 'package.json'))) {
		return;
	}

	const steamApiHeaderPath = path.join(releaseAppGreenworksPath, 'deps', 'steamworks_sdk', 'public', 'steam', 'steam_api.h');
	if (fs.existsSync(steamApiHeaderPath)) {
		return;
	}

	throw new Error(
		formatMissingSteamworksFilesMessage(
			'Steamworks SDK headers are missing from release/app Greenworks',
			'The `steam_api.h` header was not staged with the Greenworks dependency, so the native build cannot compile against the Steamworks SDK',
			[`Missing: ${path.relative(repoRoot, steamApiHeaderPath)}`]
		)
	);
};

const stagePackageApp = () => {
	ensureReleaseAppDependencies();
	const sourceNodeModulesPath = path.join(releaseAppPath, 'node_modules');
	const targetNodeModulesPath = path.join(packageAppPath, 'node_modules');

	fs.rmSync(packageAppPath, { force: true, recursive: true });
	fs.mkdirSync(path.dirname(path.join(packageAppPath, 'package.json')), {
		recursive: true
	});
	fs.copyFileSync(path.join(releaseAppPath, 'package.json'), path.join(packageAppPath, 'package.json'));
	fs.mkdirSync(path.dirname(path.join(packageAppPath, 'pnpm-lock.yaml')), {
		recursive: true
	});
	fs.copyFileSync(path.join(releaseAppPath, 'pnpm-lock.yaml'), path.join(packageAppPath, 'pnpm-lock.yaml'));
	fs.mkdirSync(path.dirname(path.join(packageAppPath, 'pnpm-workspace.yaml')), {
		recursive: true
	});
	fs.copyFileSync(releaseAppWorkspacePath, path.join(packageAppPath, 'pnpm-workspace.yaml'));
	linkDirectory(path.join(releaseAppPath, 'dist'), path.join(packageAppPath, 'dist'));
	fs.cpSync(path.join(releaseAppPath, 'bin'), path.join(packageAppPath, 'bin'), {
		recursive: true
	});
	runPackageManager(['--dir', 'release/package-app', 'install', '--prod', '--ignore-scripts']);
	// electron-builder follows pnpm's virtual-store path, not the top-level link.
	const listOutput = capturePackageManager(['--dir', 'release/package-app', 'list', '--prod', '--json', '--depth=0']);
	const jsonStart = listOutput.search(/^\[$/m);
	if (jsonStart < 0) throw new Error('Could not read the staged pnpm dependency list.');
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- parses `pnpm list --json` output from this script's own subprocess; the greenworks path is validated before use below.
	const packages = JSON.parse(listOutput.slice(jsonStart)) as Array<{
		dependencies?: { greenworks?: { path?: string } };
	}>;
	const greenworksPath = packages[0]?.dependencies?.greenworks?.path;
	const relativePath = greenworksPath && path.relative(targetNodeModulesPath, greenworksPath);
	if (!greenworksPath || !relativePath || relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
		throw new Error('The staged Greenworks dependency is outside the package app.');
	}
	copyGreenworksRuntime(path.join(sourceNodeModulesPath, 'greenworks'), greenworksPath);
	sanitizePackageAppLock();
};

let publishMode: PublishMode = 'never';
let requiredPlatform: string | null = null;
const requestedTargets: string[] = [];
const cliArgs = process.argv.slice(2);

for (let index = 0; index < cliArgs.length; index += 1) {
	const arg = cliArgs[index];

	if (arg === '--help') {
		printUsage();
		process.exit(0);
	}

	if (arg === '--') {
		continue;
	}

	if (arg === '--publish') {
		const nextArg = cliArgs[index + 1];
		if (!isPublishMode(nextArg)) {
			throw new Error(`--publish must be one of: ${Array.from(supportedPublishModes).join(', ')}`);
		}
		publishMode = nextArg;
		index += 1;
		continue;
	}

	if (arg === '--platform') {
		const nextArg = cliArgs[index + 1];
		if (!nextArg) {
			throw new Error('--platform requires a value.');
		}
		requiredPlatform = nextArg;
		index += 1;
		continue;
	}

	if (arg.startsWith('--')) {
		throw new Error(`Unknown option: ${arg}`);
	}

	requestedTargets.push(arg);
}

if (requiredPlatform && process.platform !== requiredPlatform) {
	console.error(
		terminalStyle.error(
			fenceMessage(
				`This command requires ${requiredPlatform}`,
				`The current platform is ${process.platform}`,
				'run it from a matching environment'
			)
		)
	);
	process.exit(1);
}

if (!requiredPlatform && requestedTargets.length > 0) {
	throw new Error('Targets can only be provided together with --platform.');
}

const electronBuilderArgs = ['build', '--publish', publishMode];

if (requiredPlatform === 'linux') {
	const linuxTargets = requestedTargets.length > 0 ? requestedTargets : ['deb', 'pacman'];
	for (const target of linuxTargets) {
		if (!supportedLinuxTargets.has(target)) {
			throw new Error(`Unsupported Linux target "${target}". Supported targets: ${Array.from(supportedLinuxTargets).join(', ')}`);
		}
	}
	electronBuilderArgs.push('--linux', ...linuxTargets);
} else if (requiredPlatform) {
	throw new Error(`Unsupported platform "${requiredPlatform}".`);
}

assertSteamworksNativeDepsReady();
[releaseAppDistPath, releaseBuildPath].forEach((targetPath) => {
	fs.rmSync(targetPath, { force: true, recursive: true });
});
runPackageManager(['run', 'build:block-lookup']);
runPackageManager(['run', 'build']);
stagePackageApp();
electronBuilderArgs.push('-c.directories.app=release/package-app', '-c.asarUnpack=**/node_modules/greenworks/lib/**');
runElectronBuilder(electronBuilderArgs);
