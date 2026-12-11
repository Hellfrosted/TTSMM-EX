import type { app } from 'electron';
import os from 'os';
import path from 'path';
import { USER_DATA_DIR_OVERRIDE_ENV } from 'shared/user-data';

export const FORK_USER_DATA_DIR = 'TerraTech Steam Mod Manager EX';
const USER_DATA_DIR_OVERRIDE_ARG = '--ttsmm-ex-user-data-dir=';
const USER_DATA_DIR_OVERRIDE_PLAIN_ARG = 'ttsmm-ex-user-data-dir=';

function readArgValue(prefix: string, argv: string[] = process.argv) {
	const arg = argv.find((value) => value.startsWith(prefix));
	return arg ? arg.slice(prefix.length) : undefined;
}

function fallbackAppDataDir(): string {
	return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
}

// Electron's conventional appData directory per platform, used as the
// stub getPath('appData') input to resolveUserDataPath off-electron.
export function getDefaultAppDataDir(): string {
	const appDataDirByPlatform: Record<string, () => string> = {
		darwin: () => path.join(os.homedir(), 'Library', 'Application Support'),
		win32: () => process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
	};
	return (appDataDirByPlatform[process.platform] ?? fallbackAppDataDir)();
}

export function resolveUserDataPath(
	appApi: Pick<typeof app, 'getPath'>,
	env: Partial<Record<typeof USER_DATA_DIR_OVERRIDE_ENV, string>> = process.env
) {
	const overridePath =
		env[USER_DATA_DIR_OVERRIDE_ENV] || readArgValue(USER_DATA_DIR_OVERRIDE_ARG) || readArgValue(USER_DATA_DIR_OVERRIDE_PLAIN_ARG);
	if (overridePath) {
		return path.resolve(overridePath);
	}

	return path.join(appApi.getPath('appData'), FORK_USER_DATA_DIR);
}
