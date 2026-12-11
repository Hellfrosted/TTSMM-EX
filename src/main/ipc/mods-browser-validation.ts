import { Schema } from 'effect';
import type { ValidChannel } from 'shared/ipc';
import type { ModsBrowserRefreshRequest } from 'shared/mods-browser';
import { parseEffectIpcPayload } from './ipc-validation';

const refreshRequestSchema = Schema.Struct({
	mode: Schema.Literals(['steamworks', 'web-api'])
});

export function parseModsBrowserRefreshRequest(channel: ValidChannel, payload: unknown): ModsBrowserRefreshRequest {
	return parseEffectIpcPayload(channel, refreshRequestSchema, payload, {
		onExcessProperty: 'error'
	});
}
