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

	// The renderer tsconfig pins lib to ES2022, but the Electron/Chromium runtime
	// supports the ES2023 immutable array ordering methods used throughout the
	// renderer (and shared/model code compiled into the renderer project).
	interface Array<T> {
		toReversed(): T[];
		toSorted(compareFn?: (a: T, b: T) => number): T[];
	}

	interface ReadonlyArray<T> {
		toReversed(): T[];
		toSorted(compareFn?: (a: T, b: T) => number): T[];
	}
}
