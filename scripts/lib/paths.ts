import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentFilePath = fileURLToPath(import.meta.url);
const currentDirPath = path.dirname(currentFilePath);

export const repoRoot = path.resolve(currentDirPath, '../..');
const releasePath = path.join(repoRoot, 'release');
export const releaseAppPath = path.join(releasePath, 'app');
export const releaseBuildPath = path.join(releasePath, 'build');
export const releaseAppDistPath = path.join(releaseAppPath, 'dist');
export const releaseAppNodeModulesPath = path.join(releaseAppPath, 'node_modules');
export const srcNodeModulesPath = path.join(repoRoot, 'src', 'node_modules');
