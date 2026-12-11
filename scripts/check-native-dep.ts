import fs from 'node:fs';
import path from 'node:path';
import { isExecutedDirectly } from './lib/is-main';
import { repoRoot } from './lib/paths';
import { fenceMessage, terminalStyle } from './lib/terminal-style';

interface NativeDepCheckOptions {
	existsSync?: typeof fs.existsSync;
	log?: (message: string) => void;
	readFileSync?: typeof fs.readFileSync;
	rootDir?: string;
}

export function findRootNativeDependencies(
	dependencies: Record<string, string>,
	rootDir: string,
	existsSync: typeof fs.existsSync = fs.existsSync
) {
	return Object.keys(dependencies).filter((dependencyName) => {
		return existsSync(path.join(rootDir, 'node_modules', ...dependencyName.split('/'), 'binding.gyp'));
	});
}

export function checkNativeDependencies({
	existsSync = fs.existsSync,
	log = console.log,
	readFileSync = fs.readFileSync,
	rootDir = repoRoot
}: NativeDepCheckOptions = {}) {
	const rootPackagePath = path.join(rootDir, 'package.json');
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- parses the repo-owned root package.json at this CLI boundary; a missing dependencies field returns early below.
	const { dependencies } = JSON.parse(readFileSync(rootPackagePath, 'utf8')) as {
		dependencies?: Record<string, string>;
	};

	if (!dependencies) {
		return 0;
	}

	const nativeDeps = findRootNativeDependencies(dependencies, rootDir, existsSync);
	if (nativeDeps.length === 0) {
		return 0;
	}

	const plural = nativeDeps.length > 1;
	log(`
${terminalStyle.warningBanner('Native dependencies must stay in "./release/app".')}
${terminalStyle.bold(nativeDeps.join(', '))} ${plural ? 'are native dependencies' : 'is a native dependency'} and should be installed inside of the "./release/app" folder.
 First, uninstall the packages from "./package.json":
${terminalStyle.successCommand('pnpm remove your-package')}
 ${terminalStyle.bold('Then install the native dependency in "./release/app/package.json":')}
${terminalStyle.successCommand('pnpm --dir ./release/app add your-package')}
	`);
	return 1;
}

export function runNativeDependencyCheckCli(options: NativeDepCheckOptions = {}) {
	const { log = console.log } = options;

	try {
		return checkNativeDependencies(options);
	} catch (error) {
		const cause = error instanceof Error ? error.message.trim() : String(error).trim();
		log(
			fenceMessage(
				'Native dependencies could not be checked',
				cause || 'An unknown error occurred',
				'ensure `package.json` exists and contains valid JSON, then rerun the check'
			)
		);
		return 1;
	}
}

if (isExecutedDirectly(import.meta.url)) {
	process.exit(runNativeDependencyCheckCli());
}
