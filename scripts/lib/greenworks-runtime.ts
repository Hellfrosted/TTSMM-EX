import fs from 'node:fs';
import path from 'node:path';
import { fenceMessage } from './terminal-style';

const requiredGreenworksRuntimeFiles = [
	'greenworks.js',
	path.join('lib', 'greenworks-win64.node'),
	path.join('lib', 'steam_api64.dll'),
	path.join('lib', 'sdkencryptedappticket64.dll')
];

const steamworksSetupFix =
	'run `pnpm run setup:steamworks` after configuring `STEAMWORKS_SDK_PATH` or `.steamworks-sdk-path`, then run packaging again';

export const formatMissingSteamworksFilesMessage = (what: string, why: string, missingFiles: string[]) =>
	[fenceMessage(what, why, steamworksSetupFix), ...missingFiles].join('\n');

export const copyGreenworksRuntime = (sourcePath: string, targetPath: string, platform = process.platform) => {
	const runtimeFiles =
		platform === 'linux'
			? [
					'greenworks.js',
					path.join('lib', 'greenworks-linux64.node'),
					path.join('lib', 'libsteam_api.so'),
					path.join('lib', 'libsdkencryptedappticket.so')
				]
			: requiredGreenworksRuntimeFiles;
	const missingRuntimeFiles = runtimeFiles.filter((runtimeFile) => !fs.existsSync(path.join(sourcePath, runtimeFile)));
	if (missingRuntimeFiles.length > 0) {
		throw new Error(
			formatMissingSteamworksFilesMessage(
				'Greenworks runtime files are missing from release/app',
				'The staged Greenworks runtime is incomplete, so the package app has no complete runtime to bundle',
				missingRuntimeFiles.map((runtimeFile) => `- ${path.join('node_modules', 'greenworks', runtimeFile)}`)
			)
		);
	}

	fs.rmSync(targetPath, { force: true, recursive: true });
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- parses the staged greenworks package.json at this boundary; the listed keys are deleted regardless of the remaining shape.
	const packageJson = JSON.parse(fs.readFileSync(path.join(sourcePath, 'package.json'), 'utf8')) as {
		dependencies?: Record<string, string>;
		devDependencies?: Record<string, string>;
		gypfile?: boolean;
		scripts?: Record<string, string>;
	};
	delete packageJson.dependencies;
	delete packageJson.devDependencies;
	delete packageJson.gypfile;
	delete packageJson.scripts;
	fs.mkdirSync(targetPath, { recursive: true });
	fs.writeFileSync(path.join(targetPath, 'package.json'), `${JSON.stringify(packageJson, null, 2)}\n`);
	for (const runtimeFile of runtimeFiles) {
		const targetRuntimePath = path.join(targetPath, runtimeFile);
		fs.mkdirSync(path.dirname(targetRuntimePath), { recursive: true });
		fs.copyFileSync(path.join(sourcePath, runtimeFile), targetRuntimePath);
	}
};
