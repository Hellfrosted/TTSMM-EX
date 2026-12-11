// Module customization hooks for running repo TypeScript directly under Node
// (fast-anything scan/port/verify and the *-workload.mts benchmark scripts):
// maps the tsconfig path aliases, adds the ".ts" extension Node requires, and
// transpiles repo sources to ESM. Inline source maps are emitted so stack
// traces map back to TypeScript lines; V8 CPU profiles still report generated
// positions (transpiled line drift), which only affects profile attribution.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript-legacy';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALIASES = {
	shared: path.join(root, 'src', 'shared'),
	model: path.join(root, 'src', 'model'),
	renderer: path.join(root, 'src', 'renderer'),
	util: path.join(root, 'src', 'util')
};
const EXTENSIONS = ['.ts', '.mts', '.tsx', '.js', '.mjs', '.cjs'];
const TRANSPILE_EXTENSIONS = ['.ts', '.mts', '.tsx'];

function findWithExtension(basePath) {
	for (const ext of EXTENSIONS) {
		if (existsSync(basePath + ext)) {
			return basePath + ext;
		}
	}
	return null;
}

function findIndexWithExtension(basePath) {
	for (const ext of EXTENSIONS) {
		const indexPath = path.join(basePath, `index${ext}`);
		if (existsSync(indexPath)) {
			return indexPath;
		}
	}
	return null;
}

function withExtension(basePath) {
	return findWithExtension(basePath) ?? (existsSync(basePath) ? basePath : null) ?? findIndexWithExtension(basePath);
}

function moduleResult(resolvedPath) {
	return { url: pathToFileURL(resolvedPath).href, shortCircuit: true };
}

function withExtensionOrNull(basePath) {
	const resolved = withExtension(basePath);
	return resolved ? moduleResult(resolved) : null;
}

function isRelativeSpecifier(specifier) {
	return specifier.startsWith('./') || specifier.startsWith('../');
}

function resolveAliasEntry(alias, dir, specifier) {
	if (specifier === alias) {
		return withExtensionOrNull(path.join(dir, 'index'));
	}
	if (specifier.startsWith(`${alias}/`)) {
		return withExtensionOrNull(path.join(dir, specifier.slice(alias.length + 1)));
	}
	return null;
}

function resolveAliasSpecifier(specifier) {
	for (const [alias, dir] of Object.entries(ALIASES)) {
		const resolved = resolveAliasEntry(alias, dir, specifier);
		if (resolved) {
			return resolved;
		}
	}
	return null;
}

function resolveRelative(specifier, context) {
	if (!isRelativeSpecifier(specifier)) {
		return null;
	}
	if (!context.parentURL) {
		return null;
	}
	const basePath = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
	const resolved = withExtension(basePath);
	return resolved ? moduleResult(resolved) : null;
}

export function resolve(specifier, context, nextResolve) {
	return resolveAliasSpecifier(specifier) ?? resolveRelative(specifier, context) ?? nextResolve(specifier, context);
}

function shouldTranspile(filePath) {
	return filePath.startsWith(root + path.sep) && TRANSPILE_EXTENSIONS.some((ext) => filePath.endsWith(ext));
}

function transpileSource(filePath, source) {
	// Full transpile (not Node's strip-only): repo sources use enums and bare
	// type-only imports that strip mode cannot link.
	const { outputText, sourceMapText } = ts.transpileModule(source, {
		compilerOptions: {
			module: ts.ModuleKind.ESNext,
			target: ts.ScriptTarget.ES2022,
			jsx: ts.JsxEmit.ReactJSX,
			sourceMap: true
		},
		fileName: filePath
	});
	const mapBase64 = Buffer.from(sourceMapText ?? '', 'utf8').toString('base64');
	return `${outputText}\n//# sourceMappingURL=data:application/json;base64,${mapBase64}`;
}

// Package "type" is commonjs, so Node would load repo ".ts" files as CJS and
// reject import/export syntax. Transpile them and load as ESM instead.
export function load(url, context, nextLoad) {
	if (!url.startsWith('file:')) {
		return nextLoad(url, context);
	}
	const filePath = fileURLToPath(url);
	if (!shouldTranspile(filePath)) {
		return nextLoad(url, context);
	}
	return {
		format: 'module',
		source: transpileSource(filePath, readFileSync(filePath, 'utf8')),
		shortCircuit: true
	};
}
