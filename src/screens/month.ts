import { chooseMonth } from '../core/months';
import type { MonthChoice } from '../core/months';
import type { Overview } from '../core/overview';
import type { Db } from '../data/db';
import { countPending, listDrafts, listMonths, monthOverview } from '../data/receipts';
import type { Draft } from '../data/receipts';

export type MonthData = MonthChoice & { overview: Overview; drafts: Draft[]; pending: number };

/** `wanted` is null for the current month; `today` is the local date, `YYYY-MM-DD`. */
export const loadMonth = async (db: Db, wanted: string | null, today: string): Promise<MonthData> => {
  const choice = chooseMonth(wanted, await listMonths(db), today.slice(0, 7));
  return {
    ...choice,
    overview: await monthOverview(db, choice.month),
    drafts: await listDrafts(db),
    pending: await countPending(db),
  };
};

/** Lengths of the bars, from 0 to 1. */
export const barFractions = (categories: Overview['categories']): number[] => {
  const largest = Math.max(0, ...categories.map(({ halere }) => halere));
  return categories.map(({ halere }) => (halere > 0 ? halere / largest : 0));
};

/** What belongs to the total besides the categories. */
export const extraSums = ({
  documentDiscounts,
  unassigned,
}: Pick<Overview, 'documentDiscounts' | 'unassigned'>): { label: string; halere: number }[] =>
  [
    { label: 'Slevy na doklad', halere: documentDiscounts },
    { label: 'Nerozděleno', halere: unassigned },
  ].filter(({ halere }) => halere !== 0);

/** Nothing sends a waiting receipt again until the next wake. */
export const offersSending = ({ running, pending }: { running: boolean; pending: number }): boolean =>
  !running && pending > 0;

export const draftBeingPhotographed = (drafts: Draft[], id: string | null): Draft | undefined =>
  drafts.find((draft) => draft.id === id);
