// Registers fast-anything-hooks.mjs (tsconfig aliases + ".ts" extensions) so repo
// TypeScript can run under Node's native, line-preserving type stripping.
import { register } from 'node:module';

register('./fast-anything-hooks.mjs', import.meta.url);
