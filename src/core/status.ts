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

type Amount = { totalHalere: number | null; currency: string | null };

/** Whether the receipt has an amount that can be added up. */
export const isCountable = ({ totalHalere, currency }: Amount): boolean =>
  totalHalere !== null && totalHalere !== 0 && isCzechCurrency(currency);

/** Whether the receipt belongs to the month total, whatever its status. */
export const isCounted = (receipt: Amount & { duplicateOf: string | null }): boolean =>
  isCountable(receipt) && receipt.duplicateOf === null;
