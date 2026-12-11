import { readFileSync } from 'node:fs';

import { CATEGORIES } from './categories';
import { fromModel } from './transcript';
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

if (!goldenPath) {
  it.skip('needs UCTENKY_GOLDEN', () => undefined);
} else {
  describe('against the Python validator', () => {
    const golden: Golden = JSON.parse(readFileSync(goldenPath, 'utf8'));

    it('has the same category list', () => {
      expect(CATEGORIES).toEqual(golden.categories);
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
        expect([...result.skipped].sort()).toEqual([...expected.skipped].sort());
      },
    );
  });
}
