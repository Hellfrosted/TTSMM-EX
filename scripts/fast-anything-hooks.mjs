// Resolve hook for running repo TypeScript under Node's native type stripping
// (fast-anything scan/port/verify): maps the tsconfig path aliases and adds the
// ".ts" extension Node requires, so profile line numbers match the sources.
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALIASES = {
	shared: path.join(root, 'src', 'shared'),
	model: path.join(root, 'src', 'model'),
	renderer: path.join(root, 'src', 'renderer'),
	util: path.join(root, 'src', 'util')
};

function withExtension(basePath) {
	for (const ext of ['.ts', '.tsx', '.js', '.mjs', '.cjs']) {
		if (existsSync(basePath + ext)) {
			return basePath + ext;
		}
	}
	if (existsSync(basePath)) {
		return basePath;
	}
	for (const ext of ['.ts', '.tsx', '.js', '.mjs', '.cjs']) {
		const indexPath = path.join(basePath, `index${ext}`);
		if (existsSync(indexPath)) {
			return indexPath;
		}
	}
	return null;
}

function moduleResult(resolvedPath) {
	return { url: pathToFileURL(resolvedPath).href, shortCircuit: true };
}

// Package "type" is commonjs, so Node would load repo ".ts" files as CJS and
// reject import/export syntax. Strip types here (line-preserving, like Node's
// native stripping) and load as ESM instead.
export function load(url, context, nextLoad) {
	if (url.startsWith('file:')) {
		const filePath = fileURLToPath(url);
		if (filePath.startsWith(root + path.sep) && (filePath.endsWith('.ts') || filePath.endsWith('.mts'))) {
			const source = readFileSync(filePath, 'utf8');
			return { format: 'module', source: stripTypeScriptTypes(source), shortCircuit: true };
		}
	}
	return nextLoad(url, context);
}

export function resolve(specifier, context, nextResolve) {
	for (const [alias, dir] of Object.entries(ALIASES)) {
		if (specifier === alias) {
			const resolved = withExtension(path.join(dir, 'index'));
			if (resolved) {
				return moduleResult(resolved);
			}
		} else if (specifier.startsWith(`${alias}/`)) {
			const resolved = withExtension(path.join(dir, specifier.slice(alias.length + 1)));
			if (resolved) {
				return moduleResult(resolved);
			}
		}
	}

	if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL) {
		const basePath = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
		if (!/\.[a-z0-9]+$/i.test(path.basename(basePath))) {
			const resolved = withExtension(basePath);
			if (resolved) {
				return moduleResult(resolved);
			}
		}
	}

	return nextResolve(specifier, context);
}
