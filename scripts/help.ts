import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ValidChannel } from '../src/shared/ipc';
import { isExecutedDirectly } from './lib/is-main';
import { repoRoot } from './lib/paths';

type PackageJson = {
	name?: string;
	scripts?: Record<string, string>;
};

type PackageScripts = {
	relativeManifestPath: string;
	relativeDir: string;
	packageName: string;
	scripts: Record<string, string>;
};

const sourceOwnedManifestPaths = ['package.json', 'release/app/package.json'].map((manifestPath) => path.join(repoRoot, manifestPath));

const readPackageScripts = (manifestPath: string): PackageScripts | null => {
	const rawPackageJson = fs.readFileSync(manifestPath, 'utf8');
	const packageJson = JSON.parse(rawPackageJson) as PackageJson;
	const { scripts } = packageJson;

	if (!scripts || Object.keys(scripts).length === 0) {
		return null;
	}

	const relativeManifestPath = (path.relative(repoRoot, manifestPath) || 'package.json').replace(/\\/g, '/');
	const relativeDir = path.dirname(relativeManifestPath);

	return {
		relativeManifestPath,
		relativeDir,
		packageName: packageJson.name ?? relativeManifestPath,
		scripts
	};
};

const formatRunCommand = (packageScripts: PackageScripts, scriptName: string) => {
	if (packageScripts.relativeDir === '.') {
		return `pnpm run ${scriptName}`;
	}

	return `pnpm --dir ${packageScripts.relativeDir.replace(/\\/g, '/')} run ${scriptName}`;
};

export function printPackageScripts() {
	const packageScriptSets = sourceOwnedManifestPaths
		.flatMap((manifestPath) => {
			if (!fs.existsSync(manifestPath)) {
				return [];
			}

			const packageScripts = readPackageScripts(manifestPath);
			return packageScripts ? [packageScripts] : [];
		})
		.sort((left, right) => left.relativeManifestPath.localeCompare(right.relativeManifestPath));

	console.log('Available pnpm scripts:\n');

	for (const [index, packageScripts] of packageScriptSets.entries()) {
		console.log(`${packageScripts.relativeManifestPath} (${packageScripts.packageName})`);

		for (const [scriptName, command] of Object.entries(packageScripts.scripts)) {
			console.log(`  ${formatRunCommand(packageScripts, scriptName)}`);
			console.log(`    ${command}`);
		}

		if (index < packageScriptSets.length - 1) {
			console.log('');
		}
	}
}

const BLOCK_LOOKUP_USAGE = [
	'Usage:',
	'  block-lookup search <query> [--limit N] [--user-data-dir=PATH]',
	'  block-lookup stats [--user-data-dir=PATH]'
].join('\n');

export type BlockLookupCommand =
	| { kind: 'search'; query: string; limit?: number; userDataDir?: string }
	| { kind: 'stats'; userDataDir?: string };

type ParseBlockLookupCommandResult = { ok: true; command: BlockLookupCommand } | { ok: false; message: string };

type BlockLookupOptionState = {
	limit?: number;
	positional: string[];
	userDataDir?: string;
};

const blockLookupParseFailure = (message: string): ParseBlockLookupCommandResult => ({ ok: false, message });

function takeBlockLookupOptionValue(
	args: readonly string[],
	index: number,
	arg: string,
	name: string,
	valueKind: string
): { nextIndex: number; value: string } | { error: string } {
	if (arg !== name) {
		return { nextIndex: index + 1, value: arg.slice(name.length + 1) };
	}
	const value = args[index + 1] ?? '';
	return value ? { nextIndex: index + 2, value } : { error: `${name} requires a ${valueKind} value.` };
}

function applyUserDataDirOption(state: BlockLookupOptionState, value: string): string | null {
	if (state.userDataDir !== undefined) {
		return 'Duplicate --user-data-dir option.';
	}
	state.userDataDir = value;
	return null;
}

function applyLimitOption(state: BlockLookupOptionState, subcommand: string, value: string): string | null {
	if (subcommand !== 'search') {
		return '--limit is only valid for the search subcommand.';
	}
	if (state.limit !== undefined) {
		return 'Duplicate --limit option.';
	}
	if (!/^-?\d+$/.test(value)) {
		return '--limit requires an integer value.';
	}
	state.limit = Number(value);
	return null;
}

const BLOCK_LOOKUP_VALUE_OPTIONS = ['--user-data-dir', '--limit'] as const;

function blockLookupOptionName(arg: string): string | undefined {
	return BLOCK_LOOKUP_VALUE_OPTIONS.find((name) => arg === name || arg.startsWith(`${name}=`));
}

type BlockLookupTokenStep = { nextIndex: number } | { error: string };

function applyTakenBlockLookupOption(
	state: BlockLookupOptionState,
	subcommand: string,
	name: string,
	value: string,
	nextIndex: number
): BlockLookupTokenStep {
	const error = name === '--user-data-dir' ? applyUserDataDirOption(state, value) : applyLimitOption(state, subcommand, value);
	return error ? { error } : { nextIndex };
}

function applyBlockLookupOption(
	args: readonly string[],
	index: number,
	subcommand: string,
	state: BlockLookupOptionState,
	name: string,
	arg: string
): BlockLookupTokenStep {
	const taken = takeBlockLookupOptionValue(args, index, arg, name, name === '--limit' ? 'integer' : 'path');
	return 'error' in taken ? taken : applyTakenBlockLookupOption(state, subcommand, name, taken.value, taken.nextIndex);
}

function consumePositionalBlockLookupToken(arg: string, index: number, state: BlockLookupOptionState): BlockLookupTokenStep {
	if (arg.startsWith('-')) {
		return { error: `Unknown option: ${arg}` };
	}
	state.positional.push(arg);
	return { nextIndex: index + 1 };
}

function consumeBlockLookupToken(
	args: readonly string[],
	index: number,
	subcommand: string,
	state: BlockLookupOptionState
): BlockLookupTokenStep {
	const arg = args[index] ?? '';
	const name = blockLookupOptionName(arg);
	return name ? applyBlockLookupOption(args, index, subcommand, state, name, arg) : consumePositionalBlockLookupToken(arg, index, state);
}

function parseBlockLookupOptions(args: readonly string[], subcommand: string): { state: BlockLookupOptionState } | { error: string } {
	const state: BlockLookupOptionState = { positional: [] };
	let index = 1;
	while (index < args.length) {
		const step = consumeBlockLookupToken(args, index, subcommand, state);
		if ('error' in step) {
			return step;
		}
		index = step.nextIndex;
	}
	return { state };
}

function buildStatsCommand(state: BlockLookupOptionState): ParseBlockLookupCommandResult {
	return state.positional.length > 0
		? blockLookupParseFailure(`Unexpected argument: ${state.positional[0]}`)
		: { ok: true, command: { kind: 'stats', userDataDir: state.userDataDir } };
}

function buildSearchCommand(state: BlockLookupOptionState): ParseBlockLookupCommandResult {
	const [query, extra] = state.positional;
	if (query === undefined) {
		return blockLookupParseFailure('Missing search query.');
	}
	if (extra !== undefined) {
		return blockLookupParseFailure(`Unexpected argument: ${extra}`);
	}
	return { ok: true, command: { kind: 'search', query, limit: state.limit, userDataDir: state.userDataDir } };
}

function buildBlockLookupCommand(subcommand: string, state: BlockLookupOptionState): ParseBlockLookupCommandResult {
	return subcommand === 'stats' ? buildStatsCommand(state) : buildSearchCommand(state);
}

function validateBlockLookupSubcommand(subcommand: string): string | null {
	if (['search', 'stats'].includes(subcommand)) {
		return null;
	}
	return subcommand ? `Unknown block-lookup subcommand: ${subcommand}` : 'Missing block-lookup subcommand.';
}

export function parseBlockLookupCommand(args: readonly string[]): ParseBlockLookupCommandResult {
	const subcommand = args[0] ?? '';
	const subcommandError = validateBlockLookupSubcommand(subcommand);
	if (subcommandError) {
		return blockLookupParseFailure(subcommandError);
	}
	const parsed = parseBlockLookupOptions(args, subcommand);
	return 'error' in parsed ? blockLookupParseFailure(parsed.error) : buildBlockLookupCommand(subcommand, parsed.state);
}

// Electron's conventional appData directory per platform, used only as the
// stub getPath('appData') input to resolveUserDataPath off-electron.
export function getDefaultAppDataDir(): string {
	const appDataDirByPlatform: Record<string, () => string> = {
		darwin: () => path.join(os.homedir(), 'Library', 'Application Support'),
		win32: () => process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
	};
	const fallbackAppDataDir = () => process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
	return (appDataDirByPlatform[process.platform] ?? fallbackAppDataDir)();
}

export async function resolveBlockLookupUserDataDir(userDataDirFlag?: string): Promise<string> {
	if (userDataDirFlag) {
		return path.resolve(userDataDirFlag);
	}

	const { resolveUserDataPath } = await import('../src/main/user-data');
	return resolveUserDataPath({ getPath: () => getDefaultAppDataDir() }, process.env);
}

type BlockLookupSearchRequest = { query: string; limit?: number };

async function loadBlockLookupSearchRequest(
	command: Extract<BlockLookupCommand, { kind: 'search' }>
): Promise<{ ok: true; request: BlockLookupSearchRequest } | { ok: false; message: string }> {
	const { parseBlockLookupSearchRequestPayload } = await import('../src/main/ipc/block-lookup-validation');
	try {
		return {
			ok: true,
			request: parseBlockLookupSearchRequestPayload(ValidChannel.BLOCK_LOOKUP_SEARCH, {
				query: command.query,
				...(command.limit !== undefined ? { limit: command.limit } : {})
			})
		};
	} catch (error) {
		return { ok: false, message: error instanceof Error ? error.message : String(error) };
	}
}

async function executeStatsBlockLookupCommand(userDataDir: string): Promise<number> {
	const { createBlockLookupIndexModule } = await import('../src/main/block-lookup-indexer');
	const indexModule = createBlockLookupIndexModule(userDataDir);
	console.log(JSON.stringify({ userDataDir, rows: [], stats: indexModule.getStats() }));
	return 0;
}

async function executeSearchBlockLookupCommand(
	command: Extract<BlockLookupCommand, { kind: 'search' }>,
	userDataDir: string
): Promise<number> {
	const loaded = await loadBlockLookupSearchRequest(command);
	if (!loaded.ok) {
		process.stderr.write(`Error: ${loaded.message}\n`);
		return 2;
	}
	const { createBlockLookupIndexModule } = await import('../src/main/block-lookup-indexer');
	const indexModule = createBlockLookupIndexModule(userDataDir);
	const result = indexModule.search(loaded.request);
	const rows = result.rows.map(({ renderedPreview: _renderedPreview, ...row }) => row);
	console.log(JSON.stringify({ userDataDir, rows, stats: result.stats }));
	return 0;
}

async function executeBlockLookupCommand(command: BlockLookupCommand, userDataDir: string): Promise<number> {
	return command.kind === 'stats' ? executeStatsBlockLookupCommand(userDataDir) : executeSearchBlockLookupCommand(command, userDataDir);
}

export async function runBlockLookupCommand(args: readonly string[]): Promise<number> {
	const parsed = parseBlockLookupCommand(args);
	if (!parsed.ok) {
		process.stderr.write(`Error: ${parsed.message}\n${BLOCK_LOOKUP_USAGE}\n`);
		return 2;
	}
	try {
		const userDataDir = await resolveBlockLookupUserDataDir(parsed.command.userDataDir);
		return await executeBlockLookupCommand(parsed.command, userDataDir);
	} catch (error) {
		process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
		return 1;
	}
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
	if (argv[0] === 'block-lookup') {
		return runBlockLookupCommand(argv.slice(1));
	}

	printPackageScripts();
	return 0;
}

if (isExecutedDirectly(import.meta.url)) {
	void main()
		.then((exitCode) => {
			process.exitCode = exitCode;
		})
		.catch((error: unknown) => {
			console.error(error);
			process.exitCode = 1;
		});
}
