import fs from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type InlineConfig, type PluginOption } from 'vite-plus';
import { applyRendererContentSecurityPolicy } from './src/shared/renderer-csp';

const currentFilePath = fileURLToPath(import.meta.url);
const currentDirPath = path.dirname(currentFilePath);

const resolvePath = (...segments: string[]) => path.resolve(currentDirPath, ...segments);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const readDependencies = (relativePath: string) => {
	const packageJson: unknown = JSON.parse(fs.readFileSync(resolvePath(relativePath), 'utf8'));
	return isRecord(packageJson) && isRecord(packageJson.dependencies) ? Object.keys(packageJson.dependencies) : [];
};

const matchesNodeModulePackage = (id: string, packageName: string) =>
	new RegExp(`[\\\\/]node_modules[\\\\/]${packageName.replaceAll('/', '[\\\\/]')}(?:[\\\\/]|$)`).test(id);

const REACT_PACKAGE_PATTERN = /[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)(?:[\\/]|$)/;
const REMIX_ROUTER_PATTERN = /[\\/]node_modules[\\/]@remix-run[\\/]router(?:[\\/]|$)/;
function getRendererManualChunk(id: string) {
	if (!id.includes('node_modules')) {
		return undefined;
	}

	if (REACT_PACKAGE_PATTERN.test(id) || REMIX_ROUTER_PATTERN.test(id)) {
		return 'vendor-react';
	}

	if (matchesNodeModulePackage(id, 'effect')) {
		return 'vendor-data';
	}

	return undefined;
}

const releaseAppDependencies = readDependencies('release/app/package.json');
const releaseAppDependencySet = new Set(releaseAppDependencies);
const bundledRootDependencies = readDependencies('package.json').filter((dependency) => !releaseAppDependencySet.has(dependency));
const rendererPort = Number.parseInt(process.env.PORT || '1212', 10);
const nodeBuiltinExternals = new Set([...builtinModules, ...builtinModules.map((moduleName) => `node:${moduleName}`)]);
const electronMainExternals = new Set(['electron', ...releaseAppDependencies]);

const alias = [
	{ find: /^model$/, replacement: resolvePath('src/model/index.ts') },
	{ find: /^model\//, replacement: `${resolvePath('src/model')}/` },
	{ find: /^renderer\//, replacement: `${resolvePath('src/renderer')}/` },
	{ find: /^shared\//, replacement: `${resolvePath('src/shared')}/` },
	{ find: /^util\//, replacement: `${resolvePath('src/util')}/` }
];

function isElectronMainExternal(id: string) {
	if (nodeBuiltinExternals.has(id)) {
		return true;
	}

	const [packageNameOrScope, scopedPackageName] = id.split('/');
	const packageName = packageNameOrScope?.startsWith('@') ? `${packageNameOrScope}/${scopedPackageName}` : packageNameOrScope;
	return Boolean(packageName && electronMainExternals.has(packageName));
}

function rendererContentSecurityPolicyPlugin(isDevelopment: boolean): PluginOption {
	return {
		name: 'ttsmm-renderer-csp',
		transformIndexHtml(html) {
			return applyRendererContentSecurityPolicy(html, {
				isDevelopment
			}).replaceAll(' crossorigin', '');
		}
	};
}

const mainPreloadBaseConfig = {
	configFile: false,
	publicDir: false,
	resolve: {
		alias
	},
	ssr: {
		noExternal: bundledRootDependencies
	}
} satisfies InlineConfig;

export function createMainConfig(): InlineConfig {
	return {
		...mainPreloadBaseConfig,
		build: {
			ssr: true,
			target: 'node20',
			outDir: 'release/app/dist/main',
			emptyOutDir: true,
			rolldownOptions: {
				external: isElectronMainExternal,
				input: {
					main: resolvePath('src/main/main.ts')
				},
				output: {
					format: 'cjs',
					entryFileNames: '[name].js'
				}
			}
		}
	};
}

export function createPreloadConfig(): InlineConfig {
	return {
		...mainPreloadBaseConfig,
		build: {
			ssr: true,
			target: 'node20',
			outDir: 'release/app/dist/preload',
			emptyOutDir: true,
			rolldownOptions: {
				external: isElectronMainExternal,
				input: {
					preload: resolvePath('src/main/preload.ts')
				},
				output: {
					format: 'cjs',
					entryFileNames: '[name].js'
				}
			}
		}
	};
}

export function createRendererConfig(isDevelopment: boolean): InlineConfig {
	return {
		configFile: false,
		root: resolvePath('src/renderer'),
		base: './',
		resolve: {
			alias
		},
		plugins: [rendererContentSecurityPolicyPlugin(isDevelopment), react(), tailwindcss()],
		server: {
			port: Number.isNaN(rendererPort) ? 1212 : rendererPort,
			strictPort: true
		},
		build: {
			outDir: resolvePath('release/app/dist/renderer'),
			emptyOutDir: true,
			// Electron loads the generated HTML directly from disk in production; keep asset loading explicit.
			modulePreload: false,
			// Keep image/font handling as emitted files so the renderer build does not spend time encoding
			// small assets into JS chunks during production builds.
			assetsInlineLimit: 0,
			rolldownOptions: {
				// Tailwind v4 runs through Vite's CSS post-processing plugin; Rolldown can flag that
				// as significant accumulated plugin time even when renderer wall-clock builds are fast.
				checks: {
					pluginTimings: false
				},
				input: resolvePath('src/renderer/index.html'),
				output: {
					manualChunks: getRendererManualChunk
				}
			}
		}
	};
}

export default defineConfig(({ command }) => ({
	...createRendererConfig(command === 'serve'),
	// Oxfmt (via Vite+) replaces the Biome formatter. Options mirror the
	// previous biome.jsonc style so this is a tool swap, not a restyle.
	fmt: {
		printWidth: 140,
		useTabs: true,
		singleQuote: true,
		semi: true,
		trailingComma: 'none',
		// Mirrors the ignore list migrated from biome.jsonc "files.includes".
		ignorePatterns: [
			'.codex/**',
			'.codex-worktrees/**',
			'.omo/**',
			'assets/**',
			'coverage/**',
			'logs/**',
			'output/**',
			'release/**',
			'*.log',
			'*.tsbuildinfo'
		]
	},
	// Oxlint (via Vite+) replaces the Biome linter. Mirror lint/fmt options in
	// .oxlintrc.json/.oxfmtrc.json for editor LSPs, which cannot resolve
	// this function-form config; keep all three in sync. Rules below port the
	// previous biome.jsonc selections 1:1 (a11y set, unused vars, hooks,
	// no-explicit-any); `plugins` lists the defaults explicitly because
	// setting it replaces the default plugin set.
	lint: {
		plugins: ['eslint', 'typescript', 'unicorn', 'oxc', 'react', 'jsx-a11y', 'vitest'],
		// Correctness/suspicious/perf categories were burned down from
		// ~1.3k warnings to zero and are promoted to error; explicit rules
		// below keep their severities and override them. Promote a rule to
		// error here as its warning count reaches zero.
		// Style/restriction are off: they encode conventions this codebase
		// never adopted (one-var, no-magic-numbers, sort-keys, no-ternary,
		// no-async-await…) measuring ~13k findings of pure style noise.
		// Burn-down targets correctness/suspicious/perf plus explicit rules
		// below; promote each to error as its count reaches zero. Pedantic/
		// nursery stay off: false positives / unstable rules.
		categories: {
			correctness: 'error',
			suspicious: 'error',
			pedantic: 'off',
			perf: 'error',
			style: 'off',
			restriction: 'off',
			nursery: 'off'
		},
		jsPlugins: ['@shadcn/lint'],
		options: { typeAware: true },
		rules: {
			'no-unused-vars': 'error',
			'typescript/no-explicit-any': 'error',
			'typescript/no-floating-promises': 'error',
			'react-hooks/exhaustive-deps': 'error',
			'react-hooks/rules-of-hooks': 'error',
			'shadcn/no-raw-colors': 'error',
			'jsx-a11y/no-access-key': 'error',
			'jsx-a11y/aria-unsupported-elements': 'error',
			'jsx-a11y/no-autofocus': 'error',
			'jsx-a11y/no-distracting-elements': 'error',
			'jsx-a11y/scope': 'error',
			'jsx-a11y/no-interactive-element-to-noninteractive-role': 'error',
			'jsx-a11y/label-has-associated-control': 'error',
			'jsx-a11y/no-noninteractive-element-interactions': 'error',
			'jsx-a11y/no-noninteractive-element-to-interactive-role': 'error',
			'jsx-a11y/no-noninteractive-tabindex': 'error',
			'jsx-a11y/tabindex-no-positive': 'error',
			'jsx-a11y/img-redundant-alt': 'error',
			'jsx-a11y/no-redundant-roles': 'error',
			'jsx-a11y/alt-text': 'error',
			'jsx-a11y/anchor-has-content': 'error',
			'jsx-a11y/aria-activedescendant-has-tabindex': 'error',
			'jsx-a11y/aria-props': 'error',
			'jsx-a11y/role-supports-aria-props': 'error',
			'jsx-a11y/interactive-supports-focus': 'error',
			'jsx-a11y/heading-has-content': 'error',
			'jsx-a11y/html-has-lang': 'error',
			'jsx-a11y/iframe-has-title': 'error',
			'jsx-a11y/click-events-have-key-events': 'error',
			'jsx-a11y/media-has-caption': 'error',
			'jsx-a11y/anchor-is-valid': 'error',
			'jsx-a11y/aria-role': 'error',
			'jsx-a11y/aria-proptypes': 'error',
			'jsx-a11y/autocomplete-valid': 'error',
			'jsx-a11y/no-static-element-interactions': 'error',
			// Category burn-down tuning: mock type parameters were promoted
			// to error at zero warnings; prefer-tag-over-role is a style
			// preference the old Biome a11y set never had, so it stays off.
			'vitest/require-mock-type-parameters': 'error',
			'jsx-a11y/prefer-tag-over-role': 'off',
			// Automatic JSX runtime (tsconfig jsx: react-jsx): no React import needed.
			'react/react-in-jsx-scope': 'off',
			// Fixed at promotion time; keep as errors.
			'no-unsafe-optional-chaining': 'error',
			'no-unsafe-finally': 'error',
			'no-control-regex': 'error',
			// Repo convention is explicit vitest imports (globals are not
			// enabled); these stylistic vitest rules contradict it or encode
			// whitespace/assertion-shape preferences the suite never adopted.
			'vitest/no-importing-vitest-globals': 'off',
			'vitest/prefer-expect-assertions': 'off',
			'vitest/require-test-timeout': 'off',
			'vitest/padding-around-all': 'off',
			'vitest/padding-around-expect-groups': 'off',
			'vitest/prefer-strict-equal': 'off',
			'vitest/prefer-to-be-truthy': 'off',
			'vitest/prefer-to-be-falsy': 'off'
		}
	}
}));
