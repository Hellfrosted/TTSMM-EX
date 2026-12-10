import type { ElectronApi } from 'shared/electron-api';

declare module 'react' {
	interface CSSProperties {
		[key: `--${string}`]: string | number | undefined;
	}
}

declare global {
	interface Window {
		electron: ElectronApi;
	}
}
