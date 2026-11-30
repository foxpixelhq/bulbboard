// Every mutation scripts/mutation-check.ts applies, as data (see mutation-types.ts for the shape).
import type { Mutation } from './mutation-types.ts';
import { CORE } from './mutations-core.ts';
import { DECISIONS } from './mutations-decisions.ts';
import { EXCHANGE } from './mutations-exchange.ts';
import { INBOX } from './mutations-inbox.ts';
import { IO } from './mutations-io.ts';
import { MORE } from './mutations-more.ts';
import { E2E_BATCH_1 } from './mutations-e2e-1.ts';
import { E2E_BATCH_2 } from './mutations-e2e-2.ts';
import { E2E_BATCH_3 } from './mutations-e2e-3.ts';
import { E2E_BATCH_4 } from './mutations-e2e-4.ts';
import { PAGE } from './mutations-page.ts';
import { SERVER } from './mutations-server.ts';
import { SETTINGS_UPDATES } from './mutations-settings-updates.ts';
import { STARTUP_DIALOG } from './mutations-startup-dialog.ts';

export type { Mutation };
export const MUTATIONS: Mutation[] = [...CORE, ...SETTINGS_UPDATES, ...MORE, ...IO, ...SERVER, ...PAGE, ...E2E_BATCH_1, ...E2E_BATCH_2, ...E2E_BATCH_3, ...E2E_BATCH_4, ...EXCHANGE, ...DECISIONS, ...INBOX, ...STARTUP_DIALOG];
