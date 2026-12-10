import { execSync } from 'node:child_process';
import { fenceMessage, terminalStyle } from './lib/terminal-style';
import { resolveSteamworksSdkPath, setupSteamworksNativeDeps } from './steamworks-setup';

const run = (command: string) => {
	execSync(command, { stdio: 'inherit' });
};

run('node --import=vite-plus/register ./scripts/check-native-dep.ts');

if (process.env.TTSMM_SETUP_STEAMWORKS === '1') {
	console.log(terminalStyle.cyan('Setting up native Steamworks dependencies.'));
	const steamworksSdkPath = resolveSteamworksSdkPath();
	if (!steamworksSdkPath) {
		throw new Error(
			fenceMessage(
				'`TTSMM_SETUP_STEAMWORKS=1` requires `STEAMWORKS_SDK_PATH` or `.steamworks-sdk-path` to be configured',
				'Postinstall cannot stage the Steamworks SDK without a source SDK path',
				'set `STEAMWORKS_SDK_PATH` or create `.steamworks-sdk-path` in the repo root, then rerun install'
			)
		);
	}
	setupSteamworksNativeDeps(steamworksSdkPath);
} else {
	console.log(
		terminalStyle.warning(
			'Skipping Steamworks native dependency setup. Run "pnpm run setup:steamworks" after installing the Steamworks SDK if you need Steam integration locally.'
		)
	);
}
