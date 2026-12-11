import { makeReceipt } from '../core/testReceipt';
import { BACKUP_FORMAT, planImport } from './backup';
import type { BackupReceipt, ImportPlan } from './backup';

export const makeBackupReceipt = (patch: Partial<BackupReceipt> = {}): BackupReceipt => ({
  id: 'r1',
  takenAt: '2026-03-14T10:45:00',
  status: 'done',
  error: null,
  confirmed: false,
  notDuplicate: false,
  transcript: makeReceipt(),
  categories: ['potraviny/pecivo'],
  photos: ['r1.jpg'],
  ...patch,
});

/** `fresh` receipts new to the app, the first `paid` of them without a transcript, and `skipped` it has. */
export const makePlan = ({ fresh, paid = 0, skipped = 0 }: { fresh: number; paid?: number; skipped?: number }): ImportPlan => {
  const receipts = Array.from({ length: fresh + skipped }, (_, n) =>
    makeBackupReceipt({
      id: `r${n}`,
      photos: [`r${n}.jpg`],
      ...(n < paid ? { status: 'pending', transcript: null, categories: [] } : {}),
    }),
  );
  return planImport(
    { format: BACKUP_FORMAT, receipts, categoryMap: [] },
    new Set(receipts.slice(fresh).map(({ id }) => id)),
  );
};
