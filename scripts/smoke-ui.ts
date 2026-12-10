import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { createDefaultAppConfig } from '../src/shared/app-config-defaults';
import { UI_SMOKE_ENV, UI_SMOKE_OUTPUT_ENV, UI_SMOKE_SCREENSHOT_DIR_ENV } from '../src/shared/ui-smoke';
import { USER_DATA_DIR_OVERRIDE_ENV } from '../src/shared/user-data';
import { releaseAppDistPath, releaseBuildPath, repoRoot } from './lib/paths';
import { printAndAssertSmokeOutput } from './lib/terminal-style';

if (typeof electronPath !== 'string') {
	throw new Error('Electron binary path is not a string.');
}
const electronBinary = electronPath;
const mainEntryPath = path.join(releaseAppDistPath, 'main', 'main.js');
const smokeRoot = path.join(repoRoot, 'release', 'smoke', 'ui');
const tempRoot = path.join(os.tmpdir(), 'ttsmm-ui-smoke');
const outputPath = path.join(tempRoot, 'ui-smoke-output.json');
const userDataPath = path.join(tempRoot, 'user-data');
const requestedPackagedApp = process.argv.includes('--packaged');

function resolvePackagedExecutable() {
	if (process.platform === 'win32') {
		return path.join(releaseBuildPath, 'win-unpacked', 'TTSMM-EX.exe');
	}

	if (process.platform === 'linux') {
		return path.join(releaseBuildPath, 'linux-unpacked', 'terratech-steam-mod-manager-ex');
	}

	if (process.platform === 'darwin') {
		return path.join(releaseBuildPath, 'mac', 'TTSMM-EX.app', 'Contents', 'MacOS', 'TTSMM-EX');
	}

	throw new Error(`Packaged UI smoke is not supported on ${process.platform}.`);
}

function resolveLaunchCommand() {
	const sandboxArgs = process.platform === 'linux' ? ['--no-sandbox'] : [];

	if (requestedPackagedApp) {
		const executablePath = resolvePackagedExecutable();
		if (!fs.existsSync(executablePath)) {
			throw new Error(
				`Packaged app executable is missing at ${executablePath}. Run pnpm run package before pnpm run smoke:ui -- --packaged.`
			);
		}
		return {
			command: executablePath,
			args: sandboxArgs
		};
	}

	if (!fs.existsSync(mainEntryPath)) {
		throw new Error(`Built Electron main entry is missing at ${mainEntryPath}. Run pnpm run build before pnpm run smoke:ui.`);
	}

	return {
		command: electronBinary,
		args: [...sandboxArgs, repoRoot]
	};
}

function seedSmokeUserData() {
	const config = {
		...createDefaultAppConfig(process.platform),
		activeCollection: 'default',
		gameExec: process.execPath,
		ignoredValidationErrors: {},
		userOverrides: {}
	};
	fs.mkdirSync(userDataPath, { recursive: true });
	fs.writeFileSync(
		path.join(userDataPath, 'config.json'),
		JSON.stringify(config, (_, value) => (typeof value === 'bigint' ? value.toString() : value), 4),
		'utf8'
	);
	fs.mkdirSync(path.join(userDataPath, 'collections'), { recursive: true });
	fs.writeFileSync(path.join(userDataPath, 'collections', 'default.json'), JSON.stringify({ mods: [] }, null, 4), 'utf8');
}

fs.rmSync(smokeRoot, { recursive: true, force: true });
fs.rmSync(userDataPath, { recursive: true, force: true });
fs.rmSync(outputPath, { force: true });
seedSmokeUserData();

const env = { ...process.env };
for (const key of Object.keys(env)) {
	if (key.toLowerCase() === 'electron_run_as_node') {
		delete env[key];
	}
}
env.NODE_ENV = 'production';
env.TTSMM_EX_DISABLE_AUTO_UPDATES = '1';
env[UI_SMOKE_ENV] = '1';
env[USER_DATA_DIR_OVERRIDE_ENV] = userDataPath;
env[UI_SMOKE_OUTPUT_ENV] = outputPath;
env[UI_SMOKE_SCREENSHOT_DIR_ENV] = smokeRoot;
env.ELECTRON_ENABLE_LOGGING = '1';

const launch = resolveLaunchCommand();
if (requestedPackagedApp) {
	const appAsar = path.join(path.dirname(launch.command), 'resources', 'app.asar');
	const greenworks = path.join(appAsar, 'node_modules', 'greenworks');
	execFileSync(electronBinary, ['-e', 'require(process.argv[1])', greenworks], {
		env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
		stdio: 'inherit'
	});
}
let succeeded = false;
try {
	const result = spawnSync(launch.command, launch.args, {
		cwd: repoRoot,
		env,
		stdio: 'pipe',
		encoding: 'utf8',
		timeout: 90000
	});

	if (result.error) {
		if (!fs.existsSync(outputPath)) {
			console.error(result.stdout);
			console.error(result.stderr);
		}
		throw result.error;
	}

	if (!fs.existsSync(outputPath)) {
		throw new Error(
			[
				'UI smoke test did not produce output.',
				`stdout: ${result.stdout || '<empty>'}`,
				`stderr: ${result.stderr || '<empty>'}`,
				`outputPath: ${outputPath}`,
				`userDataPath: ${userDataPath}`
			].join('\n')
		);
	}

	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- reads the JSON output file written by the Electron UI smoke run under test; results/lifecycle are validated below before use.
	const output = JSON.parse(fs.readFileSync(outputPath, 'utf8')) as {
		error?: string;
		results?: Array<{
			name: string;
			screenshotPath: string;
			metrics: Record<string, unknown>;
		}>;
		consoleMessages?: Array<{
			level: string;
			message: string;
			lineNumber: number;
			sourceId: string;
		}>;
		lifecycle?: unknown[];
		packaged?: boolean;
		ipcCalls?: unknown;
	};

	printAndAssertSmokeOutput(output, result.status, 'UI');

	if (!output.results || output.results.length < 4) {
		throw new Error('UI smoke test did not complete all renderer checkpoints.');
	}
	if (requestedPackagedApp && !output.packaged) {
		throw new Error('Packaged UI smoke did not run the packaged application.');
	}

	if (output.lifecycle && output.lifecycle.length > 0) {
		throw new Error(`UI smoke test captured renderer lifecycle failures: ${JSON.stringify(output.lifecycle, null, 2)}`);
	}

	console.log(`UI smoke screenshots written to ${pathToFileURL(smokeRoot).toString()}`);
	succeeded = true;
} finally {
	if (succeeded) {
		fs.rmSync(userDataPath, { recursive: true, force: true });
		fs.rmSync(outputPath, { force: true });
	}
}
