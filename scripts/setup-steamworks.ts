import { fenceMessage, terminalStyle } from './lib/terminal-style';
import { resolveSteamworksSdkPath, setupSteamworksNativeDeps } from './steamworks-setup';

try {
	const steamworksSdkPath = resolveSteamworksSdkPath();
	if (!steamworksSdkPath) {
		throw new Error(
			fenceMessage(
				'The Steamworks SDK path is not configured',
				'Setup cannot locate the source SDK to stage into Greenworks',
				'set `STEAMWORKS_SDK_PATH` or create a `.steamworks-sdk-path` file in the repo root'
			)
		);
	}

	console.log(terminalStyle.cyan('Installing and rebuilding native Steamworks dependencies.'));
	console.log(terminalStyle.cyan(`Using Steamworks SDK at: ${steamworksSdkPath}`));
	setupSteamworksNativeDeps(steamworksSdkPath);
	console.log(terminalStyle.success('Steamworks native dependencies are ready.'));
} catch (error) {
	console.error(terminalStyle.error(error instanceof Error ? error.message : String(error)));
	throw error;
}
