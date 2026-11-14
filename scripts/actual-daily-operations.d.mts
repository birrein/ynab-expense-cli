import type { CommandHandlers } from './actual-runtime/actual-daily-dispatcher.ts';
import type { FinancialCommandOperations } from './actual-runtime/actual-daily-dispatcher.ts';

export const commandHandlers: CommandHandlers;
export const financialCommandOperations: FinancialCommandOperations;
export function cleanupTemporaryClients(): Promise<void>;
