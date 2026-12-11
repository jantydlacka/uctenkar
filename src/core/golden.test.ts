import { readFileSync } from 'node:fs';

import { CATEGORIES } from './categories';
import { parseDecimal } from './money';
import { fromModel } from './transcript';
import type { TranscriptItem } from './transcript';
import { validate } from './validate';

// Archive records and the findings of the original Python validator, produced outside the repo.
const goldenPath = process.env.UCTENKY_GOLDEN;

type ArchiveRecord = {
  uctenka: { polozky: { poradi: number }[] } & Record<string, unknown>;
  odvozene: { polozky: { poradi: number; kategorie: string }[] };
};
type GoldenCase = {
  receipt: number;
  variant: string;
  record: ArchiveRecord;
  expected: { findings: { check: string; severity: string }[]; skipped: string[] };
};
type Golden = { today: string; categories: string[]; cases: GoldenCase[] };

// The archive keeps categories apart from the transcription, in `odvozene`; the app has them on the item.
const toModelAnswer = ({ uctenka, odvozene }: ArchiveRecord) => ({
  ...uctenka,
  polozky: uctenka.polozky.map((item) => ({
    ...item,
    kategorie: odvozene.polozky.find((derived) => derived.poradi === item.poradi)?.kategorie,
  })),
});

// Deliberate deviations from the Python validator.
const APP_ONLY_CATEGORIES = ['obleceni-obuv'];

// Python skips the line check of an item that prints neither quantity nor unit price; the app finds
// nothing to check there. The app skips it only for a line with some of the three missing or unreadable.
const lineCheckSkipped = ({ mnozstvi, cena_za_jednotku, cena }: TranscriptItem): boolean =>
  !(mnozstvi === null && cena_za_jednotku === null) &&
  [mnozstvi, cena_za_jednotku, cena].some((text) => text === null || parseDecimal(text) === null);

const expectedSkipped = (python: string[], items: TranscriptItem[]): string[] =>
  items.some(lineCheckSkipped) ? python : python.filter((check) => check !== 'cena_radku');

if (!goldenPath) {
  it.skip('needs UCTENKY_GOLDEN', () => undefined);
} else {
  describe('against the Python validator', () => {
    const golden: Golden = JSON.parse(readFileSync(goldenPath, 'utf8'));

    it('has the same category list, and its own additions', () => {
      expect(CATEGORIES.filter((category) => !APP_ONLY_CATEGORIES.includes(category))).toEqual(golden.categories);
    });

    it('covers every receipt with every variant', () => {
      expect(new Set(golden.cases.map((c) => c.receipt)).size).toBe(14);
      expect(new Set(golden.cases.map((c) => c.variant)).size).toBe(15);
      expect(golden.cases).toHaveLength(14 * 15);
    });

    it.each(golden.cases.map((c) => [`receipt ${c.receipt}, ${c.variant}`, c] as const))(
      '%s',
      (_name, { record, expected }) => {
        const transcript = fromModel(toModelAnswer(record));
        if ('invalid' in transcript || 'notReceipt' in transcript) {
          throw new Error(`record did not convert: ${JSON.stringify(transcript)}`);
        }

        const result = validate(transcript, golden.today);

        expect(result.findings.map(({ check, severity }) => ({ check, severity }))).toEqual(
          expected.findings,
        );
        expect([...result.skipped].sort()).toEqual(expectedSkipped(expected.skipped, transcript.polozky).sort());
      },
    );
  });
}
