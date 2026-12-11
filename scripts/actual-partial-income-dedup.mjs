// Existing pending ledger entries still protect retained CLI operations.
export function pendingPartialIncomeConflict(c,l){const str=JSON.stringify(c);return Object.values(l.partialHistoricalIncomeDedups??{}).some(a=>a?.status==='pending'&&a.candidate&&[a.candidate.oldTransaction.id,...a.candidate.components.flatMap(x=>[x.transaction.id,x.transaction.imported_id])].some(v=>v&&str.includes(v)))}
