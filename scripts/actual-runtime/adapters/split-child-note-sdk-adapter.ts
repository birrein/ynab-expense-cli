// SDK updates replace a split child rather than merging its fields.
// The caller owns locking, fresh snapshot/revalidation, backup and audit.
export type SplitChildSnapshot = Readonly<Record<string, unknown> & {
  id: string;
  parent_id: string;
  notes?: string | null;
}>;
export type SplitParentSnapshot = Readonly<Record<string, unknown> & {
  id: string;
  subtransactions: readonly SplitChildSnapshot[];
}>;
export interface SplitChildNoteSdkPort {
  updateTransaction(id: string, fields: Record<string, unknown>): Promise<unknown>;
}

export async function writeSplitChildNote(
  sdk: SplitChildNoteSdkPort,
  parent: SplitParentSnapshot,
  child: SplitChildSnapshot,
  newNote: string,
): Promise<void> {
  if (child.parent_id !== parent.id || !parent.subtransactions.some(t => t.id === child.id)) {
    throw new Error('Selected child does not belong to the verified parent');
  }
  // Preserve the entire verified SDK record, including unknown financial fields.
  // A bare { notes } payload makes Actual replace the child with defaults.
  await sdk.updateTransaction(child.id, { ...child, notes: newNote });
}
