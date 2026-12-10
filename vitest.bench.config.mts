import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite-plus';

const currentFilePath = fileURLToPath(import.meta.url);
const currentDirPath = path.dirname(currentFilePath);
const resolvePath = (...segments: string[]) => path.resolve(currentDirPath, ...segments);

const alias = {
	model: resolvePath('src/model'),
	renderer: resolvePath('src/renderer'),
	shared: resolvePath('src/shared'),
	util: resolvePath('src/util')
};

export default defineConfig({
	resolve: {
		alias
	},
	test: {
		environment: 'node',
		include: [],
		benchmark: {
			include: ['src/__benchmarks__/**/*.bench.ts']
		}
	}
});
