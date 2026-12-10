// @vitest-environment node

import fs from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import ts from 'typescript-legacy';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const rendererRoot = path.join(root, 'src', 'renderer');
const rendererStateRoot = path.join(rendererRoot, 'state');
const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];
const sourceExtensionSet = new Set(sourceExtensions);

function walkSourceFiles(directoryPath: string): string[] {
	const entries = fs.readdirSync(directoryPath, { withFileTypes: true });
	const files: string[] = [];

	for (const entry of entries) {
		const entryPath = path.join(directoryPath, entry.name);
		if (entry.isDirectory()) {
			if (entry.name === '__tests__' || entry.name === 'node_modules') {
				continue;
			}
			files.push(...walkSourceFiles(entryPath));
			continue;
		}

		if (entry.isFile() && sourceExtensionSet.has(path.extname(entry.name)) && !entry.name.endsWith('.d.ts')) {
			files.push(entryPath);
		}
	}

	return files;
}

function resolveRelativeImport(importerPath: string, specifier: string): string | undefined {
	const candidatePath = path.resolve(path.dirname(importerPath), specifier);
	const candidates = [
		candidatePath,
		...sourceExtensions.map((extension) => `${candidatePath}${extension}`),
		...sourceExtensions.map((extension) => path.join(candidatePath, `index${extension}`))
	];

	return candidates.find((candidate) => fs.existsSync(candidate));
}

function getStringLiteralSpecifier(node: ts.Node): string | undefined {
	if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
		const specifier = node.moduleSpecifier;
		return specifier && ts.isStringLiteral(specifier) ? specifier.text : undefined;
	}

	if (
		ts.isCallExpression(node) &&
		node.expression.kind === ts.SyntaxKind.ImportKeyword &&
		node.arguments.length === 1 &&
		ts.isStringLiteral(node.arguments[0])
	) {
		return node.arguments[0].text;
	}

	return undefined;
}

function collectRelativeRendererStateImports() {
	const violations: string[] = [];

	for (const filePath of walkSourceFiles(rendererRoot)) {
		const sourceText = fs.readFileSync(filePath, 'utf8');
		const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);

		const visit = (node: ts.Node) => {
			const specifier = getStringLiteralSpecifier(node);
			if (specifier?.startsWith('.')) {
				const resolvedImport = resolveRelativeImport(filePath, specifier);
				if (resolvedImport && path.relative(rendererStateRoot, resolvedImport).split(path.sep)[0] !== '..') {
					const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
					const relativeFilePath = path.relative(root, filePath).replaceAll('\\', '/');
					violations.push(`${relativeFilePath}:${line + 1}:${character + 1} imports ${specifier}`);
				}
			}

			ts.forEachChild(node, visit);
		};

		visit(sourceFile);
	}

	return violations;
}

type LayerTier = 'main' | 'renderer' | 'shared' | 'model' | 'util' | 'scripts' | 'test-support';
type ImportTarget = LayerTier | 'src' | 'electron' | 'node' | 'react' | 'external';

const layerTierList: LayerTier[] = ['main', 'renderer', 'shared', 'model', 'util', 'scripts', 'test-support'];
const layerRoots: Record<LayerTier, string> = {
	main: path.join(root, 'src', 'main'),
	renderer: path.join(root, 'src', 'renderer'),
	shared: path.join(root, 'src', 'shared'),
	model: path.join(root, 'src', 'model'),
	util: path.join(root, 'src', 'util'),
	scripts: path.join(root, 'scripts'),
	'test-support': path.join(root, 'test-support')
};
const allowedInternalTargets: Record<LayerTier, ReadonlySet<ImportTarget>> = {
	main: new Set(['main', 'model', 'shared']),
	renderer: new Set(['renderer', 'model', 'shared', 'util']),
	shared: new Set(['shared', 'model']),
	model: new Set(['model', 'shared']),
	util: new Set(['util', 'shared']),
	scripts: new Set(['scripts', 'shared']),
	'test-support': new Set(['test-support'])
};
// Narrow exception for the Rat Stack CLI projection spike: scripts/help.ts is a
// read-only block-lookup search/stats projection and may import exactly these
// main modules (enumerated as fully resolved files). Every other scripts -> main
// edge remains forbidden.
const scriptMainImportExceptions: Record<string, ReadonlySet<string>> = {
	'scripts/help.ts': new Set([
		path.resolve(root, 'src/main/block-lookup-indexer.ts'),
		path.resolve(root, 'src/main/ipc/block-lookup-validation.ts'),
		path.resolve(root, 'src/main/user-data.ts')
	])
};

function isAllowedScriptMainImport(importerFilePath: string, specifier: string): boolean {
	const relativeImporterPath = path.relative(root, path.resolve(importerFilePath)).replaceAll('\\', '/');
	const allowedTargets = scriptMainImportExceptions[relativeImporterPath];
	if (!allowedTargets) {
		return false;
	}

	const resolvedImport = resolveRelativeImport(importerFilePath, specifier);
	return resolvedImport !== undefined && allowedTargets.has(path.resolve(resolvedImport));
}

const builtinModuleNames = new Set(builtinModules.map((moduleName) => moduleName.replace(/^node:/, '').split('/')[0]));

interface ImportSpecifierInfo {
	specifier: string;
	isTypeOnly: boolean;
}

function isTypeOnlyImportDeclaration(node: ts.ImportDeclaration): boolean {
	const importClause = node.importClause;
	if (!importClause) {
		return false;
	}
	if (importClause.isTypeOnly) {
		return true;
	}
	if (importClause.name) {
		return false;
	}
	const namedBindings = importClause.namedBindings;
	if (!namedBindings || !ts.isNamedImports(namedBindings) || namedBindings.elements.length === 0) {
		return false;
	}
	return namedBindings.elements.every((element) => element.isTypeOnly);
}

function isTypeOnlyExportDeclaration(node: ts.ExportDeclaration): boolean {
	if (node.isTypeOnly) {
		return true;
	}
	const exportClause = node.exportClause;
	if (!exportClause || !ts.isNamedExports(exportClause) || exportClause.elements.length === 0) {
		return false;
	}
	return exportClause.elements.every((element) => element.isTypeOnly);
}

function getImportDeclarationInfo(node: ts.ImportDeclaration): ImportSpecifierInfo | undefined {
	return ts.isStringLiteral(node.moduleSpecifier)
		? { specifier: node.moduleSpecifier.text, isTypeOnly: isTypeOnlyImportDeclaration(node) }
		: undefined;
}

function getExportDeclarationInfo(node: ts.ExportDeclaration): ImportSpecifierInfo | undefined {
	return node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
		? { specifier: node.moduleSpecifier.text, isTypeOnly: isTypeOnlyExportDeclaration(node) }
		: undefined;
}

function getImportEqualsInfo(node: ts.ImportEqualsDeclaration): ImportSpecifierInfo | undefined {
	const moduleReference = node.moduleReference;
	return ts.isExternalModuleReference(moduleReference) && ts.isStringLiteral(moduleReference.expression)
		? { specifier: moduleReference.expression.text, isTypeOnly: node.isTypeOnly }
		: undefined;
}

function getCallExpressionInfo(node: ts.CallExpression): ImportSpecifierInfo | undefined {
	if (node.arguments.length < 1 || !ts.isStringLiteral(node.arguments[0])) {
		return undefined;
	}
	const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
	const isRequireCall = ts.isIdentifier(node.expression) && node.expression.text === 'require';
	return isDynamicImport || isRequireCall ? { specifier: node.arguments[0].text, isTypeOnly: false } : undefined;
}

function getImportSpecifierInfo(node: ts.Node): ImportSpecifierInfo | undefined {
	if (ts.isImportDeclaration(node)) {
		return getImportDeclarationInfo(node);
	}
	if (ts.isExportDeclaration(node)) {
		return getExportDeclarationInfo(node);
	}
	if (ts.isImportEqualsDeclaration(node)) {
		return getImportEqualsInfo(node);
	}
	return ts.isCallExpression(node) ? getCallExpressionInfo(node) : undefined;
}

function getTierForPath(filePath: string): ImportTarget {
	const relativePath = path.relative(root, path.resolve(filePath)).replaceAll('\\', '/');

	for (const tier of layerTierList) {
		const rootPrefix = path.relative(root, layerRoots[tier]).replaceAll('\\', '/');
		if (relativePath === rootPrefix || relativePath.startsWith(`${rootPrefix}/`)) {
			return tier;
		}
	}

	if (relativePath === 'src' || relativePath.startsWith('src/')) {
		return 'src';
	}

	return 'external';
}

function isLayerTier(target: ImportTarget): target is LayerTier {
	return target in layerRoots;
}

function resolveAliasSpecifier(specifier: string): string | undefined {
	if (specifier === 'model') {
		return path.join(root, 'src', 'model', 'index.ts');
	}
	if (specifier.startsWith('model/')) {
		return path.join(root, 'src', 'model', specifier.slice('model/'.length));
	}
	if (specifier.startsWith('renderer/')) {
		return path.join(root, 'src', 'renderer', specifier.slice('renderer/'.length));
	}
	if (specifier.startsWith('shared/')) {
		return path.join(root, 'src', 'shared', specifier.slice('shared/'.length));
	}
	if (specifier.startsWith('util/')) {
		return path.join(root, 'src', 'util', specifier.slice('util/'.length));
	}
	return undefined;
}

const ROOT_PREFIXED_SPECIFIERS = ['src/', 'scripts/', 'test-support/'] as const;

function isRelativeSpecifier(specifier: string): boolean {
	return ['./', '../'].some((prefix) => specifier.startsWith(prefix)) || specifier === '.' || specifier === '..';
}

function getRelativeOrAbsoluteTarget(importerFilePath: string, specifierText: string, specifier: string): ImportTarget | undefined {
	if (!isRelativeSpecifier(specifier) && !path.isAbsolute(specifierText)) {
		return undefined;
	}
	const candidatePath = path.isAbsolute(specifierText)
		? path.resolve(specifierText)
		: path.resolve(path.dirname(importerFilePath), specifier);
	return getTierForPath(candidatePath);
}

function getRootPrefixedTarget(specifier: string): ImportTarget | undefined {
	return ROOT_PREFIXED_SPECIFIERS.some((prefix) => specifier.startsWith(prefix))
		? getTierForPath(path.resolve(root, specifier))
		: undefined;
}

function getPathImportTarget(importerFilePath: string, specifierText: string, specifier: string): ImportTarget | undefined {
	const aliasPath = resolveAliasSpecifier(specifier);
	if (aliasPath) {
		return getTierForPath(aliasPath);
	}
	return getRelativeOrAbsoluteTarget(importerFilePath, specifierText, specifier) ?? getRootPrefixedTarget(specifier);
}

function getPackageImportTarget(specifier: string): ImportTarget {
	if (specifier.startsWith('node:')) {
		return 'node';
	}
	const firstSegment = specifier.split('/')[0];
	if (firstSegment === 'electron' || builtinModuleNames.has(firstSegment)) {
		return firstSegment === 'electron' ? 'electron' : 'node';
	}
	return firstSegment === 'react' || firstSegment === 'react-dom' ? 'react' : 'external';
}

function getImportTarget(importerFilePath: string, specifierText: string): ImportTarget {
	const specifier = specifierText.replaceAll('\\', '/');
	return getPathImportTarget(importerFilePath, specifierText, specifier) ?? getPackageImportTarget(specifier);
}

const electronForbiddenTiers: ReadonlySet<LayerTier> = new Set(['renderer', 'shared', 'model', 'util', 'test-support']);
const nodeForbiddenTiers: ReadonlySet<LayerTier> = new Set(['renderer', 'shared', 'model', 'util']);

function getForbiddenPackageImport(importerTier: LayerTier, target: ImportTarget, isTypeOnly: boolean): boolean | undefined {
	if (target === 'electron') {
		return electronForbiddenTiers.has(importerTier);
	}
	if (target === 'node') {
		return nodeForbiddenTiers.has(importerTier);
	}
	if (target === 'react') {
		return importerTier === 'shared' || importerTier === 'model' ? !isTypeOnly : importerTier === 'util';
	}
	return target === 'external' ? false : undefined;
}

function isForbiddenLayerImport(
	importerTier: LayerTier,
	target: ImportTarget,
	isTypeOnly: boolean,
	importerFilePath?: string,
	specifier?: string
): boolean {
	if (importerFilePath && specifier && isAllowedScriptMainImport(importerFilePath, specifier)) {
		return false;
	}
	if (target === importerTier) {
		return false;
	}
	const packageResult = getForbiddenPackageImport(importerTier, target, isTypeOnly);
	return packageResult ?? !allowedInternalTargets[importerTier].has(target);
}

interface ClassifiedImport {
	importerTier: ImportTarget;
	target: ImportTarget;
	forbidden: boolean;
}

function classifyLayerImport(importerFilePath: string, specifier: string, isTypeOnly = false): ClassifiedImport {
	const importerTier = getTierForPath(importerFilePath);
	const target = getImportTarget(importerFilePath, specifier);
	return {
		importerTier,
		target,
		forbidden: isLayerTier(importerTier) && isForbiddenLayerImport(importerTier, target, isTypeOnly, importerFilePath, specifier)
	};
}

function collectLayerViolations(importerTier: LayerTier): string[] {
	const violations: string[] = [];

	for (const filePath of walkSourceFiles(layerRoots[importerTier])) {
		const sourceText = fs.readFileSync(filePath, 'utf8');
		const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);

		const visit = (node: ts.Node) => {
			const importInfo = getImportSpecifierInfo(node);
			if (importInfo) {
				const target = getImportTarget(filePath, importInfo.specifier);
				if (isForbiddenLayerImport(importerTier, target, importInfo.isTypeOnly, filePath, importInfo.specifier)) {
					const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
					const relativeFilePath = path.relative(root, filePath).replaceAll('\\', '/');
					violations.push(`${relativeFilePath}:${line + 1}:${character + 1} imports ${importInfo.specifier} (${importerTier}→${target})`);
				}
			}

			ts.forEachChild(node, visit);
		};

		visit(sourceFile);
	}

	return violations.sort();
}

describe('renderer state import identity', () => {
	it('keeps renderer state imports on the canonical renderer/state alias', () => {
		expect(collectRelativeRendererStateImports()).toEqual([]);
	});
});

describe('layer boundary imports', () => {
	it('main does not import renderer, util, or other forbidden layers', () => {
		expect(collectLayerViolations('main')).toEqual([]);
	});

	it('renderer does not import main, electron, or node builtins', () => {
		expect(collectLayerViolations('renderer')).toEqual([]);
	});

	it('shared does not import main, renderer, util, electron, node, or react values', () => {
		expect(collectLayerViolations('shared')).toEqual([]);
	});

	it('model does not import main, renderer, util, electron, node, or react values', () => {
		expect(collectLayerViolations('model')).toEqual([]);
	});

	it('util does not import main, renderer, model, electron, node, or react', () => {
		expect(collectLayerViolations('util')).toEqual([]);
	});

	it('scripts does not import main (outside the help.ts Rat Stack exception), renderer, model, util, or test-support', () => {
		expect(collectLayerViolations('scripts')).toEqual([]);
	});

	it('test-support does not import src or electron', () => {
		expect(collectLayerViolations('test-support')).toEqual([]);
	});

	it('classifies planted boundary violations in isolation', () => {
		const classify = (importerPath: string, specifier: string, isTypeOnly = false) =>
			classifyLayerImport(path.join(root, importerPath), specifier, isTypeOnly);

		expect(classify('src/renderer/App.tsx', '../main/main')).toMatchObject({ importerTier: 'renderer', target: 'main', forbidden: true });
		expect(classify('src/renderer/App.tsx', '../main/main', true)).toMatchObject({ target: 'main', forbidden: true });
		expect(classify('src/renderer/App.tsx', 'electron')).toMatchObject({ target: 'electron', forbidden: true });
		expect(classify('src/renderer/App.tsx', 'electron/main')).toMatchObject({ target: 'electron', forbidden: true });
		expect(classify('src/renderer/App.tsx', 'electron-log')).toMatchObject({ target: 'external', forbidden: false });
		expect(classify('src/renderer/App.tsx', 'node:fs')).toMatchObject({ target: 'node', forbidden: true });
		expect(classify('src/renderer/App.tsx', 'fs/promises')).toMatchObject({ target: 'node', forbidden: true });
		expect(classify('src/renderer/App.tsx', 'fs-extra')).toMatchObject({ target: 'external', forbidden: false });
		expect(classify('src/renderer/App.tsx', 'util/Date')).toMatchObject({ target: 'util', forbidden: false });
		expect(classify('src/renderer/App.tsx', 'model/AppConfig')).toMatchObject({ target: 'model', forbidden: false });

		expect(classify('src/main/main.ts', 'renderer/runtime')).toMatchObject({ target: 'renderer', forbidden: true });
		expect(classify('src/main/main.ts', 'util/Date', true)).toMatchObject({ target: 'util', forbidden: true });
		expect(classify('src/main/ipc/ipc-handler.ts', '../util')).toMatchObject({ target: 'main', forbidden: false });
		expect(classify('src/main/main.ts', 'model/AppConfig')).toMatchObject({ target: 'model', forbidden: false });
		expect(classify('src/main/main.ts', 'electron')).toMatchObject({ target: 'electron', forbidden: false });
		expect(classify('src/main/main.ts', 'electron-updater')).toMatchObject({ target: 'external', forbidden: false });

		expect(classify('src/model/ModCollection.ts', 'react')).toMatchObject({ target: 'react', forbidden: true });
		expect(classify('src/model/ModCollection.ts', 'react', true)).toMatchObject({ target: 'react', forbidden: false });
		expect(classify('src/model/ModCollection.ts', 'react/jsx-runtime')).toMatchObject({ target: 'react', forbidden: true });
		expect(classify('src/model/ModCollection.ts', 'shared/effect-errors')).toMatchObject({ target: 'shared', forbidden: false });
		expect(classify('src/model/collection-validator.ts', 'electron-log', true)).toMatchObject({ target: 'external', forbidden: false });
		expect(classify('src/model/collection-validator.ts', '../renderer/runtime')).toMatchObject({ target: 'renderer', forbidden: true });

		expect(classify('src/shared/ipc.ts', 'react')).toMatchObject({ target: 'react', forbidden: true });
		expect(classify('src/shared/ipc.ts', 'react', true)).toMatchObject({ target: 'react', forbidden: false });
		expect(classify('src/shared/electron-api.ts', 'model/AppConfig', true)).toMatchObject({ target: 'model', forbidden: false });
		expect(classify('src/shared/ipc.ts', 'node:path')).toMatchObject({ target: 'node', forbidden: true });

		expect(classify('src/util/Sleep.ts', 'shared/effect-errors')).toMatchObject({ target: 'shared', forbidden: false });
		expect(classify('src/util/Sleep.ts', 'model/AppConfig')).toMatchObject({ target: 'model', forbidden: true });
		expect(classify('src/util/Sleep.ts', 'renderer/runtime')).toMatchObject({ target: 'renderer', forbidden: true });
		expect(classify('src/util/Sleep.ts', 'react', true)).toMatchObject({ target: 'react', forbidden: true });

		expect(classify('scripts/package.ts', '../src/model/Mod')).toMatchObject({ target: 'model', forbidden: true });
		expect(classify('scripts/help.ts', '../src/main/block-lookup-indexer')).toMatchObject({ target: 'main', forbidden: false });
		expect(classify('scripts/help.ts', '../src/main/ipc/block-lookup-validation')).toMatchObject({ target: 'main', forbidden: false });
		expect(classify('scripts/help.ts', '../src/main/user-data')).toMatchObject({ target: 'main', forbidden: false });
		expect(classify('scripts/help.ts', '../src/main/main')).toMatchObject({ target: 'main', forbidden: true });
		expect(classify('scripts/help.ts', '../src/main/block-lookup')).toMatchObject({ target: 'main', forbidden: true });
		expect(classify('scripts/package.ts', '../src/main/block-lookup-indexer')).toMatchObject({ target: 'main', forbidden: true });
		expect(classify('scripts/smoke-ui.ts', '../src/shared/ui-smoke')).toMatchObject({ target: 'shared', forbidden: false });
		expect(classify('scripts/package.ts', '../vite.config')).toMatchObject({ target: 'external', forbidden: false });
		expect(classify('scripts/vite-dev.ts', 'electron')).toMatchObject({ target: 'electron', forbidden: false });

		expect(classify('test-support/electron-main.ts', '../src/shared/ipc')).toMatchObject({ target: 'shared', forbidden: true });
		expect(classify('test-support/electron-main.ts', 'electron')).toMatchObject({ target: 'electron', forbidden: true });
		expect(classify('test-support/electron-main.ts', 'vitest')).toMatchObject({ target: 'external', forbidden: false });

		const snippetFile = ts.createSourceFile(
			path.join(root, 'src', 'model', 'snippet.ts'),
			[
				"import { A } from 'react';",
				"import type { B } from 'react';",
				"import { type C } from 'react';",
				"export { D } from '../renderer/runtime';",
				"const loaded = require('../main/main');",
				"const lazy = import('electron');",
				'void loaded;',
				'void lazy;'
			].join('\n'),
			ts.ScriptTarget.Latest,
			true
		);
		const extracted: ImportSpecifierInfo[] = [];
		const visitSnippet = (node: ts.Node) => {
			const importInfo = getImportSpecifierInfo(node);
			if (importInfo) {
				extracted.push(importInfo);
			}
			ts.forEachChild(node, visitSnippet);
		};
		visitSnippet(snippetFile);

		expect(extracted).toEqual([
			{ specifier: 'react', isTypeOnly: false },
			{ specifier: 'react', isTypeOnly: true },
			{ specifier: 'react', isTypeOnly: true },
			{ specifier: '../renderer/runtime', isTypeOnly: false },
			{ specifier: '../main/main', isTypeOnly: false },
			{ specifier: 'electron', isTypeOnly: false }
		]);
		expect(classifyLayerImport(snippetFile.fileName, '../renderer/runtime')).toMatchObject({ target: 'renderer', forbidden: true });
	});
});
