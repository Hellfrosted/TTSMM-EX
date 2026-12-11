import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import electronPath from 'electron';
import { releaseAppNodeModulesPath, repoRoot } from './paths';

const workerDir = path.join(repoRoot, 'scripts', '.tmp');

if (typeof electronPath !== 'string') {
	throw new Error('Electron binary path is not a string.');
}
const electronBinary = electronPath;

export interface ElectronWorkerOptions {
	readonly outputFileName: string;
	readonly workerFileName: string;
}

export interface ElectronWorker {
	readonly cleanup: () => void;
	readonly outputPath: string;
	readonly run: (workerScript: string, timeoutMs: number) => SpawnSyncReturns<string>;
}

/**
 * Writes a transient worker script, runs it under the Electron binary and
 * cleans both the script and its JSON output up afterwards.
 */
export function createElectronWorker({ outputFileName, workerFileName }: ElectronWorkerOptions): ElectronWorker {
	const outputPath = path.join(os.tmpdir(), outputFileName);
	const workerPath = path.join(workerDir, workerFileName);

	const cleanup = () => {
		fs.rmSync(outputPath, { force: true });
		fs.rmSync(workerPath, { force: true });
		if (fs.existsSync(workerDir) && fs.readdirSync(workerDir).length === 0) {
			fs.rmSync(workerDir, { recursive: true, force: true });
		}
	};

	const run = (workerScript: string, timeoutMs: number) => {
		fs.mkdirSync(workerDir, { recursive: true });
		fs.writeFileSync(workerPath, workerScript);
		if (fs.existsSync(outputPath)) {
			fs.rmSync(outputPath, { force: true });
		}

		const result = spawnSync(electronBinary, [workerPath], {
			cwd: repoRoot,
			env: {
				...process.env,
				NODE_PATH: [releaseAppNodeModulesPath, process.env.NODE_PATH].filter(Boolean).join(path.delimiter),
				NODE_OPTIONS: '--import=vite-plus/register'
			},
			stdio: 'pipe',
			encoding: 'utf8',
			timeout: timeoutMs
		});
		if (result.error) {
			throw result.error;
		}
		return result;
	};

	return { cleanup, outputPath, run };
}
