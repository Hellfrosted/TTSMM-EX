import { createRoot } from 'react-dom/client';

import { AppRouter } from './routes';

const rootElement = document.getElementById('root');

if (!rootElement) {
	throw new Error('Root element not found');
}

if (typeof BigInt !== 'undefined' && typeof Reflect.get(BigInt.prototype, 'toJSON') !== 'function') {
	// React's development render instrumentation stringifies props/state and will throw on bigint without a toJSON hook.
	// oxlint-disable-next-line no-extend-native -- intentional BigInt toJSON polyfill for React dev instrumentation; see comment above.
	Object.defineProperty(BigInt.prototype, 'toJSON', {
		value() {
			return this.toString();
		},
		configurable: true,
		writable: true
	});
}

createRoot(rootElement).render(<AppRouter />);
