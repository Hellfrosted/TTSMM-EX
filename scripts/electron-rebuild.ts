import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { releaseAppPath, repoRoot } from './lib/paths';

const releaseAppPackagePath = path.join(releaseAppPath, 'package.json');
const rootPackagePath = path.join(repoRoot, 'package.json');
const installedElectronPackagePath = path.join(repoRoot, 'node_modules', 'electron', 'package.json');
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- parses the repo-owned release/app package.json at this script boundary.
const releaseAppPackage = JSON.parse(fs.readFileSync(releaseAppPackagePath, 'utf8')) as {
	dependencies?: Record<string, string>;
};
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- parses the repo-owned root package.json at this script boundary.
const rootPackage = JSON.parse(fs.readFileSync(rootPackagePath, 'utf8')) as {
	devDependencies?: Record<string, string>;
};
let electronVersion = '';
if (fs.existsSync(installedElectronPackagePath)) {
	const rawElectronPackage = fs.readFileSync(installedElectronPackagePath, 'utf8');
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- parses the installed electron package.json from node_modules at this script boundary.
	const electronPkg = JSON.parse(rawElectronPackage) as { version: string };
	electronVersion = electronPkg.version;
} else {
	electronVersion = (rootPackage.devDependencies?.electron || '').replace(/^[^\d]*/, '');
}

if (Object.keys(releaseAppPackage.dependencies || {}).length > 0 && fs.existsSync(path.join(releaseAppPath, 'node_modules'))) {
	const electronRebuildCmd = `../../node_modules/.bin/electron-rebuild --force --types prod,dev,optional --version ${electronVersion} --module-dir .`;
	const command = process.platform === 'win32' ? electronRebuildCmd.replace(/\//g, '\\') : electronRebuildCmd;
	execSync(command, {
		cwd: releaseAppPath,
		stdio: 'inherit'
	});
}
