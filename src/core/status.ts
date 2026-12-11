import type { Transcript } from './transcript';
import { isCzechCurrency } from './validate';
import type { ValidateResult } from './validate';

export type Status = 'draft' | 'pending' | 'processing' | 'done' | 'review' | 'error';

/** `offline`: not sent; `retry`: worth another attempt; `stop`: no receipt can be sent now; `permanent`: give up. */
export type FailureKind = 'offline' | 'retry' | 'stop' | 'permanent';

const MAX_ATTEMPTS = 3;

/** Status of a receipt with this transcript. */
export const statusOf = (t: Transcript, { findings }: ValidateResult): 'done' | 'review' => {
  const hasError = findings.some((finding) => finding.severity === 'error');
  const hasUnknownCategory = t.polozky.some((item) => item.kategorie_neznama !== null);
  return hasError || hasUnknownCategory ? 'review' : 'done';
};

/** `previousStatus` is null when the receipt has never been transcribed. */
export const afterFailure = (
  { attempts, previousStatus }: { attempts: number; previousStatus: Status | null },
  kind: FailureKind,
): { status: Status; attempts: number } => {
  const attemptsAfter = kind === 'retry' ? attempts + 1 : attempts;
  const givesUp = kind === 'permanent' || (kind === 'retry' && attemptsAfter >= MAX_ATTEMPTS);
  return { status: givesUp ? (previousStatus ?? 'error') : 'pending', attempts: attemptsAfter };
};

/** Whether the receipt belongs to the month total, whatever its status. */
export const isCounted = (receipt: {
  totalHalere: number | null;
  currency: string | null;
  duplicateOf: string | null;
}): boolean =>
  receipt.totalHalere !== null && isCzechCurrency(receipt.currency) && receipt.duplicateOf === null;
