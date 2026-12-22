import { describe } from 'vitest';

/** Base URL of a running server stack (e.g. http://localhost:3000). Unset means live suites are skipped. */
export const LIVE_URL: string | undefined = process.env['CONTEXT_LIVE_URL'];

/** `describe` that is reported as skipped unless CONTEXT_LIVE_URL is set. */
export const liveDescribe = describe.skipIf(LIVE_URL === undefined);
