// Existing pending ledger entries still protect retained CLI operations.
export function hasPendingPartialMigration(ledger){return Object.values(ledger.historicalAccountMigrations??{}).some(a=>a?.status==='pending');}
