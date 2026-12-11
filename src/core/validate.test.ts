import { makeItem, makeNonPayerReceipt, makeReceipt, TODAY } from './testReceipt';
import { validate } from './validate';
import type { Transcript } from './transcript';

const checksOf = (t: Transcript) => validate(t, TODAY).findings.map((f) => f.check);

const cardPayment = (amount: string) => [{ typ: 'karta', castka: amount, vraceno: '0.00' }];

describe('validate: sums', () => {
  it('consistent receipt has no findings and nothing skipped', () => {
    expect(validate(makeReceipt(), TODAY)).toEqual({ findings: [], skipped: [] });
  });

  it('items must add up to the total', () => {
    expect(checksOf(makeReceipt({ celkem: '20.00' }))).toContain('soucet_polozek');
  });

  it('a whole-receipt discount counts into the sum', () => {
    const t = makeReceipt({
      slevy_dokladu: [{ nazev: 'COUPON', castka: '-5.00', dph_sazba: null }],
      celkem: '25.00',
      k_uhrade: '25.00',
      platby: cardPayment('25.00'),
      dph_rekapitulace: [{ sazba: 12, zaklad: '22.32', dph: '2.68', celkem: '25.00' }],
    });
    expect(checksOf(t)).not.toContain('soucet_polozek');
  });

  it('an item discount counts into the sum', () => {
    const t = makeReceipt({
      celkem: '23.00',
      k_uhrade: '23.00',
      platby: cardPayment('23.00'),
      dph_rekapitulace: [{ sazba: 12, zaklad: '20.54', dph: '2.46', celkem: '23.00' }],
      polozky: [makeItem({ slevy: [{ nazev: 'AFTER DISCOUNT', castka: '-7.00' }] })],
    });
    expect(checksOf(t)).not.toContain('soucet_polozek');
  });
});

describe('validate: nothing to count', () => {
  const errorsOf = (t: Transcript) =>
    validate(t, TODAY).findings.filter((f) => f.severity === 'error').map((f) => f.check);

  it('no items is an error', () => {
    expect(errorsOf(makeReceipt({ polozky: [] }))).toContain('chybi_polozky');
  });

  it.each(['0', '0.00', '-0,00'])('a total of %s is an error even when everything adds up', (zero) => {
    const t = makeReceipt({
      celkem: zero,
      k_uhrade: '0',
      platby: [],
      polozky: [makeItem({ slevy: [{ nazev: 'FREE', castka: '-30.00' }] })],
      dph_rekapitulace: null,
    });
    expect(errorsOf(t)).toEqual(['nulove_celkem']);
  });
});

describe('validate: payment', () => {
  it('rounding must lead from the total to the amount due', () => {
    expect(checksOf(makeReceipt({ zaokrouhleni: '0.10' }))).toContain('zaokrouhleni');
  });

  it('payments must add up to the amount due', () => {
    expect(checksOf(makeReceipt({ platby: cardPayment('20.00') }))).toContain('platby');
  });

  it('cash with change passes', () => {
    const t = makeReceipt({ platby: [{ typ: 'hotovost', castka: '50.00', vraceno: '20.00' }] });
    expect(checksOf(t)).not.toContain('platby');
  });
});

describe('validate: VAT', () => {
  it('item sums per rate must match the recap', () => {
    const t = makeReceipt({
      dph_rekapitulace: [{ sazba: 12, zaklad: '17.86', dph: '2.14', celkem: '20.00' }],
    });
    expect(checksOf(t)).toContain('dph_po_sazbach');
  });

  it('base plus VAT must give the recap row total', () => {
    const t = makeReceipt({
      dph_rekapitulace: [{ sazba: 12, zaklad: '20.00', dph: '3.21', celkem: '30.00' }],
    });
    expect(checksOf(t)).toContain('dph_radek');
  });

  it('an item rate missing from the recap is a finding', () => {
    const t = makeReceipt({ polozky: [makeItem({ dph_sazba: 21 })] });
    expect(checksOf(t)).toContain('dph_sazba_chybi');
  });

  it('non-payer produces no VAT findings', () => {
    const vatChecks = checksOf(makeNonPayerReceipt()).filter((c) => c.startsWith('dph'));
    expect(vatChecks).toEqual([]);
  });

  it('a whole-receipt discount without a rate skips the per-rate check', () => {
    const t = makeReceipt({
      slevy_dokladu: [{ nazev: 'COUPON', castka: '-5.00', dph_sazba: null }],
      celkem: '25.00',
      k_uhrade: '25.00',
      platby: cardPayment('25.00'),
      dph_rekapitulace: [{ sazba: 12, zaklad: '22.32', dph: '2.68', celkem: '25.00' }],
      polozky: [makeItem({ cena: '30.00' })],
    });
    const result = validate(t, TODAY);
    expect(result.findings.map((f) => f.check)).not.toContain('dph_po_sazbach');
    expect(result.skipped).toContain('dph_po_sazbach');
  });

  it('a missing base skips the row check', () => {
    const t = makeReceipt({
      dph_rekapitulace: [{ sazba: 12, zaklad: null, dph: '3.21', celkem: '30.00' }],
    });
    const result = validate(t, TODAY);
    expect(result.findings.map((f) => f.check)).not.toContain('dph_radek');
    expect(result.skipped).toContain('dph_radek');
  });

  it('a missing base does not disable the per-rate check', () => {
    const t = makeReceipt({
      dph_rekapitulace: [{ sazba: 12, zaklad: null, dph: '3.21', celkem: '20.00' }],
    });
    expect(checksOf(t)).toContain('dph_po_sazbach');
  });

  it('a missing row total skips the row check', () => {
    const t = makeReceipt({
      dph_rekapitulace: [{ sazba: 12, zaklad: '26.79', dph: '3.21', celkem: null }],
    });
    const result = validate(t, TODAY);
    expect(result.findings).toEqual([]);
    expect(result.skipped).toContain('dph_radek');
  });

  it('without a row total the per-rate check compares to base plus VAT', () => {
    const t = makeReceipt({
      dph_rekapitulace: [{ sazba: 12, zaklad: '17.86', dph: '2.14', celkem: null }],
    });
    expect(checksOf(t)).toContain('dph_po_sazbach');
  });

  it('skipping one check does not switch off the others', () => {
    const t = makeReceipt({
      slevy_dokladu: [{ nazev: 'COUPON', castka: '-5.00', dph_sazba: null }],
      celkem: '25.00',
      k_uhrade: '25.00',
      platby: cardPayment('25.00'),
      dph_rekapitulace: [{ sazba: 12, zaklad: '20.00', dph: '2.68', celkem: '25.00' }],
    });
    expect(checksOf(t)).toContain('dph_radek');
  });

  it('skipped VAT checks are listed for a non-payer', () => {
    expect(validate(makeNonPayerReceipt(), TODAY).skipped).toEqual(
      expect.arrayContaining(['dph_po_sazbach', 'dph_radek', 'dph_sazba_chybi']),
    );
  });

  it('nothing is skipped for a payer', () => {
    expect(validate(makeReceipt(), TODAY).skipped).toEqual([]);
  });
});

describe('validate: items', () => {
  it('quantity times unit price must match the line price', () => {
    const t = makeReceipt({ polozky: [makeItem({ mnozstvi: '2' })] });
    expect(checksOf(t)).toContain('cena_radku');
  });

  it('weighed item rounding passes: 0.250 x 187.90 = 46.98', () => {
    const t = makeReceipt({
      celkem: '46.98',
      k_uhrade: '46.98',
      platby: cardPayment('46.98'),
      dph_rekapitulace: [{ sazba: 12, zaklad: '41.94', dph: '5.04', celkem: '46.98' }],
      polozky: [
        makeItem({
          mnozstvi: '0.250',
          jednotka: 'kg',
          cena_za_jednotku: '187.90',
          cena: '46.98',
          ean: null,
        }),
      ],
    });
    expect(validate(t, TODAY).findings).toEqual([]);
  });

  it('weighed item that is off by more than the tolerance fails', () => {
    const t = makeReceipt({
      celkem: '47.20',
      k_uhrade: '47.20',
      platby: cardPayment('47.20'),
      dph_rekapitulace: [{ sazba: 12, zaklad: '42.14', dph: '5.06', celkem: '47.20' }],
      polozky: [
        makeItem({
          mnozstvi: '0.250',
          jednotka: 'kg',
          cena_za_jednotku: '187.90',
          cena: '47.20',
          ean: null,
        }),
      ],
    });
    expect(checksOf(t)).toEqual(['cena_radku']);
  });

  it('a bad EAN check digit is only a warning', () => {
    const t = makeReceipt({ polozky: [makeItem({ ean: '8590000000009' })] });
    const eanFindings = validate(t, TODAY).findings.filter((f) => f.check === 'ean');
    expect(eanFindings.map((f) => f.severity)).toEqual(['warning']);
  });

  it('a valid EAN raises nothing', () => {
    expect(checksOf(makeReceipt())).not.toContain('ean');
  });

  it('a code that is not 13 digits is not checked', () => {
    const t = makeReceipt({ polozky: [makeItem({ ean: '12345678' })] });
    expect(checksOf(t)).not.toContain('ean');
  });
});

describe('validate: date', () => {
  it('a date in the future is a finding', () => {
    expect(checksOf(makeReceipt({ datum: '2099-01-01' }))).toContain('datum_mimo_rozsah');
  });

  it('a date before 2015 is a finding', () => {
    expect(checksOf(makeReceipt({ datum: '2009-01-01' }))).toContain('datum_mimo_rozsah');
  });

  it('today and 2015-01-01 are inside the range', () => {
    expect(checksOf(makeReceipt({ datum: TODAY }))).toEqual([]);
    expect(checksOf(makeReceipt({ datum: '2015-01-01' }))).toEqual([]);
  });

  it('an impossible date is a finding', () => {
    const result = validate(makeReceipt({ datum: '2026-02-31' }), TODAY);
    expect(result.findings).toEqual([
      expect.objectContaining({ check: 'datum_mimo_rozsah', severity: 'error' }),
    ]);
  });

  it('text that is not an ISO date is a finding', () => {
    expect(checksOf(makeReceipt({ datum: '31.8.2026' }))).toContain('datum_mimo_rozsah');
  });

  it('a leap day is accepted only in a leap year', () => {
    expect(checksOf(makeReceipt({ datum: '2024-02-29' }))).toEqual([]);
    expect(checksOf(makeReceipt({ datum: '2025-02-29' }))).toContain('datum_mimo_rozsah');
  });

  it('a missing date is not a finding but is listed as skipped', () => {
    const result = validate(makeReceipt({ datum: null }), TODAY);
    expect(result.findings).toEqual([]);
    expect(result.skipped).toEqual(['datum_mimo_rozsah']);
  });
});

describe('validate: missing and unreadable data', () => {
  it('an unreadable amount is an error finding, not a crash', () => {
    const t = makeReceipt({ polozky: [makeItem({ cena: '1?,90' })] });
    const finding = validate(t, TODAY).findings.find((f) => f.check === 'necitelna_castka');
    expect(finding).toEqual(expect.objectContaining({ severity: 'error' }));
  });

  it('an unreadable amount is reported once and its checks are skipped, not guessed', () => {
    const t = makeReceipt({ polozky: [makeItem({ cena: '1?,90' })] });
    const result = validate(t, TODAY);
    expect(result.findings.map((f) => f.check)).toEqual(['necitelna_castka']);
    expect(result.skipped).toEqual(
      expect.arrayContaining(['soucet_polozek', 'cena_radku', 'dph_po_sazbach']),
    );
  });

  it('an unreadable total is one finding', () => {
    const result = validate(makeReceipt({ celkem: 'abc' }), TODAY);
    expect(result.findings.map((f) => f.check)).toEqual(['necitelna_castka']);
    expect(result.skipped).toEqual(expect.arrayContaining(['soucet_polozek', 'zaokrouhleni']));
  });

  it('a missing total is an error finding', () => {
    const result = validate(makeReceipt({ celkem: null }), TODAY);
    expect(result.findings).toEqual([
      expect.objectContaining({ check: 'chybi_celkem', severity: 'error' }),
    ]);
    expect(result.skipped).toEqual(expect.arrayContaining(['soucet_polozek', 'zaokrouhleni']));
  });

  it('missing rounding means zero, without a finding', () => {
    const result = validate(makeReceipt({ zaokrouhleni: null }), TODAY);
    expect(result).toEqual({ findings: [], skipped: [] });
  });

  it('a missing amount due skips rounding and payments', () => {
    const result = validate(makeReceipt({ k_uhrade: null }), TODAY);
    expect(result.findings).toEqual([]);
    expect(result.skipped).toEqual(['zaokrouhleni', 'platby']);
  });

  it('no payments skips the payment check', () => {
    const result = validate(makeReceipt({ platby: [] }), TODAY);
    expect(result.findings).toEqual([]);
    expect(result.skipped).toEqual(['platby']);
  });

  it.each([
    ['unit price', { cena_za_jednotku: null }],
    ['quantity', { mnozstvi: null }],
  ])('an item without its %s skips only its line check', (_, patch) => {
    const t = makeReceipt({ polozky: [makeItem(patch)] });
    const result = validate(t, TODAY);
    expect(result.findings).toEqual([]);
    expect(result.skipped).toEqual(['cena_radku']);
  });

  it('an item with neither quantity nor unit price has no line check to skip', () => {
    const t = makeReceipt({ polozky: [makeItem({ mnozstvi: null, cena_za_jednotku: null })] });
    expect(validate(t, TODAY)).toEqual({ findings: [], skipped: [] });
  });

  it('an unreadable quantity without a unit price still skips the line check', () => {
    const t = makeReceipt({ polozky: [makeItem({ mnozstvi: '?', cena_za_jednotku: null })] });
    expect(validate(t, TODAY).skipped).toEqual(['cena_radku']);
  });

  it('a receipt with lines without quantity and a recap without bases skips only the VAT rows', () => {
    const t = makeReceipt({
      celkem: '243.90',
      zaokrouhleni: null,
      k_uhrade: '243.90',
      polozky: [
        makeItem({ poradi: 1, nazev: 'SAMPLE JUICE', mnozstvi: '10', cena_za_jednotku: '19.90', cena: '199.00',
          slevy: [{ nazev: 'MULTIPACK', castka: '-50.00' }], dph_sazba: 21, ean: null }),
        makeItem({ poradi: 2, nazev: 'SAMPLE BOTTLE DEPOSIT', typ: 'zaloha', mnozstvi: '10', cena_za_jednotku: '3.00',
          cena: '30.00', dph_sazba: 0, ean: null, kategorie: 'obaly/zaloha' }),
        makeItem({ poradi: 3, nazev: 'SAMPLE CRATE DEPOSIT', typ: 'zaloha', mnozstvi: null, cena_za_jednotku: null,
          cena: '50.00', dph_sazba: 0, ean: null, kategorie: 'obaly/zaloha' }),
        makeItem({ poradi: 4, nazev: 'SAMPLE ROLLS', mnozstvi: null, cena_za_jednotku: null, cena: '14.90',
          dph_sazba: 12, ean: null }),
      ],
      platby: [
        { typ: 'karta', castka: '163.90', vraceno: null },
        { typ: 'vykup_lahvi', castka: '80.00', vraceno: null },
      ],
      dph_rekapitulace: [
        { sazba: 0, zaklad: null, dph: '0.00', celkem: '80.00' },
        { sazba: 12, zaklad: null, dph: '1.60', celkem: '14.90' },
        { sazba: 21, zaklad: null, dph: '25.86', celkem: '149.00' },
      ],
    });
    expect(validate(t, TODAY)).toEqual({ findings: [], skipped: ['dph_radek'] });
  });
});

describe('validate: decimals', () => {
  it('a total with three decimals is an error, even when everything adds up', () => {
    const t = makeReceipt({
      celkem: '1.234',
      zaokrouhleni: null,
      k_uhrade: '1.234',
      polozky: [makeItem({ mnozstvi: null, cena_za_jednotku: null, cena: '1.234' })],
      platby: cardPayment('1.234'),
      dph_rekapitulace: null,
    });
    expect(validate(t, TODAY).findings).toEqual([
      { check: 'desetinna_mista', text: 'Částka „1.234“ (celkem) má víc než dvě desetinná místa.', severity: 'error' },
      {
        check: 'desetinna_mista',
        text: 'Částka „1.234“ (položka 1, cena) má víc než dvě desetinná místa.',
        severity: 'error',
      },
    ]);
  });

  it('counts the printed decimals, also zeros', () => {
    const t = makeReceipt({ celkem: '30,000', k_uhrade: '30.000' });
    expect(checksOf(t)).toEqual(['desetinna_mista']);
  });

  it.each(['30', '30.5', '30,50', '-30.00'])('%s is a whole amount of haléře', (cena) => {
    const t = makeReceipt({ polozky: [makeItem({ cena, mnozstvi: null, cena_za_jednotku: null })] });
    expect(checksOf(t)).not.toContain('desetinna_mista');
  });

  it('a unit price may have more decimals', () => {
    const t = makeReceipt({ polozky: [makeItem({ mnozstvi: '0.5', cena_za_jednotku: '60.004' })] });
    expect(checksOf(t)).toEqual([]);
  });
});

describe('validate: currency', () => {
  it('a foreign currency is an error finding', () => {
    const finding = validate(makeReceipt({ mena: 'EUR' }), TODAY).findings.find(
      (f) => f.check === 'cizi_mena',
    );
    expect(finding).toEqual(expect.objectContaining({ severity: 'error' }));
  });

  it.each([null, 'Kč', 'CZK', 'czk', ' kč '])('currency %j is fine and gets checked', (mena) => {
    expect(validate(makeReceipt({ mena }), TODAY)).toEqual({ findings: [], skipped: [] });
  });
});

describe('validate: returned bottles', () => {
  it('a bottle-return payment next to a card payment passes', () => {
    const t = makeReceipt({
      celkem: '100.00',
      k_uhrade: '100.00',
      platby: [
        { typ: 'karta', castka: '80.00', vraceno: null },
        { typ: 'vykup_lahvi', castka: '20.00', vraceno: null },
      ],
      polozky: [makeItem({ cena: '100.00', cena_za_jednotku: '100.00', ean: null })],
      dph_rekapitulace: [{ sazba: 12, zaklad: '89.29', dph: '10.71', celkem: '100.00' }],
    });
    expect(validate(t, TODAY).findings).toEqual([]);
  });

  it('a negative deposit line passes', () => {
    const t = makeReceipt({
      celkem: '100.00',
      k_uhrade: '100.00',
      platby: cardPayment('100.00'),
      polozky: [
        makeItem({ cena: '120.00', cena_za_jednotku: '120.00', ean: null }),
        makeItem({
          poradi: 2,
          typ: 'zaloha',
          nazev: 'DEPOSIT RETURN',
          cena: '-20.00',
          cena_za_jednotku: '-20.00',
          ean: null,
          dph_sazba: 12,
          kategorie: 'obaly/zaloha',
        }),
      ],
      dph_rekapitulace: [{ sazba: 12, zaklad: '89.29', dph: '10.71', celkem: '100.00' }],
    });
    expect(validate(t, TODAY).findings).toEqual([]);
  });
});

describe('validate: category', () => {
  it('an unrecognised category is a warning that keeps the original text', () => {
    const t = makeReceipt({
      polozky: [makeItem({ kategorie: 'ostatni', kategorie_neznama: 'elektro' })],
    });
    const finding = validate(t, TODAY).findings.find((f) => f.check === 'neznama_kategorie');
    expect(finding).toEqual(expect.objectContaining({ severity: 'warning' }));
    expect(finding?.text).toContain('elektro');
  });
});

describe('validate: finding texts', () => {
  it('are Czech and mention the amounts', () => {
    const finding = validate(makeReceipt({ celkem: '20.00' }), TODAY).findings.find(
      (f) => f.check === 'soucet_polozek',
    );
    expect(finding?.text).toBe('Součet položek se slevami 30,00 se nerovná celkové částce 20,00.');
  });
});

describe('validate: every part of the receipt takes part', () => {
  const recapFor = (celkem: string) => [{ sazba: 12, zaklad: null, dph: '0.00', celkem }];

  it('an unreadable price does not make the next item of the same rate look wrong', () => {
    const t = makeReceipt({
      celkem: '60.00',
      k_uhrade: '60.00',
      platby: cardPayment('60.00'),
      dph_rekapitulace: recapFor('60.00'),
      polozky: [makeItem({ cena: '3?.00' }), makeItem({ poradi: 2 })],
    });
    const result = validate(t, TODAY);
    expect(result.findings.map((f) => f.check)).toEqual(['necitelna_castka']);
    expect(result.skipped).toContain('dph_po_sazbach');
  });

  it('every item has its line checked, not only the first', () => {
    const t = makeReceipt({
      celkem: '60.00',
      k_uhrade: '60.00',
      platby: cardPayment('60.00'),
      dph_rekapitulace: [{ sazba: 12, zaklad: '53.57', dph: '6.43', celkem: '60.00' }],
      polozky: [makeItem(), makeItem({ poradi: 2, mnozstvi: '3' })],
    });
    expect(checksOf(t)).toEqual(['cena_radku']);
  });

  it('every item has its EAN checked, not only the first', () => {
    const t = makeReceipt({
      celkem: '60.00',
      k_uhrade: '60.00',
      platby: cardPayment('60.00'),
      dph_rekapitulace: [{ sazba: 12, zaklad: '53.57', dph: '6.43', celkem: '60.00' }],
      polozky: [makeItem(), makeItem({ poradi: 2, ean: '8590000000009' })],
    });
    expect(checksOf(t)).toEqual(['ean']);
  });

  it('a non-payer with a recap printed is not checked against it', () => {
    const t = makeReceipt({
      platce_dph: false,
      dph_rekapitulace: [{ sazba: 12, zaklad: '1.00', dph: '1.00', celkem: '9.00' }],
    });
    const result = validate(t, TODAY);
    expect(result.findings).toEqual([]);
    expect(result.skipped).toEqual(['dph_po_sazbach', 'dph_radek', 'dph_sazba_chybi']);
  });

  it('a payer with no recap is not checked against one', () => {
    const result = validate(makeReceipt({ dph_rekapitulace: null }), TODAY);
    expect(result.findings).toEqual([]);
    expect(result.skipped).toEqual(['dph_po_sazbach', 'dph_radek', 'dph_sazba_chybi']);
  });

  it('an item without a VAT rate on a receipt with a recap is a finding', () => {
    const t = makeReceipt({ polozky: [makeItem({ dph_sazba: null })] });
    expect(checksOf(t)).toEqual(['dph_sazba_chybi']);
  });

  it('a whole-receipt discount with a rate is not guessed into the rate sums', () => {
    const t = makeReceipt({
      slevy_dokladu: [{ nazev: 'COUPON', castka: '-5.00', dph_sazba: 12 }],
      celkem: '25.00',
      k_uhrade: '25.00',
      platby: cardPayment('25.00'),
      dph_rekapitulace: [{ sazba: 12, zaklad: '22.32', dph: '2.68', celkem: '25.00' }],
    });
    const result = validate(t, TODAY);
    expect(result.findings).toEqual([]);
    expect(result.skipped).toEqual(['dph_po_sazbach']);
  });

  it('the amount due is read from its own field, not from the total', () => {
    const result = validate(makeReceipt({ k_uhrade: '31.00', platby: cardPayment('31.00') }), TODAY);
    expect(result.findings.map((f) => f.check)).toEqual(['zaokrouhleni']);
  });

  it('a payment counts by its amount and its change', () => {
    const t = makeReceipt({
      platby: [
        { typ: 'karta', castka: '10.00', vraceno: null },
        { typ: 'hotovost', castka: '40.00', vraceno: '20.00' },
      ],
    });
    expect(validate(t, TODAY).findings).toEqual([]);
    const off = makeReceipt({
      platby: [
        { typ: 'karta', castka: '10.00', vraceno: null },
        { typ: 'hotovost', castka: '40.00', vraceno: '19.00' },
      ],
    });
    expect(checksOf(off)).toEqual(['platby']);
  });

  it('rounding counts: 29.90 + 0.10 = 30.00 due', () => {
    const t = makeReceipt({ celkem: '29.90', zaokrouhleni: '0.10' });
    expect(checksOf(t)).toEqual(['soucet_polozek']);
    const ok = makeReceipt({
      celkem: '30.00',
      zaokrouhleni: '-0.10',
      k_uhrade: '29.90',
      platby: cardPayment('29.90'),
    });
    expect(checksOf(ok)).toEqual([]);
  });
});

describe('validate: unreadable amounts are named wherever they are', () => {
  const unreadable = (t: Transcript) => {
    const result = validate(t, TODAY);
    return result.findings.filter((f) => f.check === 'necitelna_castka');
  };

  it.each([
    ['item discount', makeReceipt({ polozky: [makeItem({ slevy: [{ nazev: null, castka: 'x' }] })] })],
    ['receipt discount', makeReceipt({ slevy_dokladu: [{ nazev: null, castka: 'x', dph_sazba: null }] })],
    ['rounding', makeReceipt({ zaokrouhleni: 'x' })],
    ['amount due', makeReceipt({ k_uhrade: 'x' })],
    ['payment amount', makeReceipt({ platby: [{ typ: 'karta', castka: 'x', vraceno: null }] })],
    ['change', makeReceipt({ platby: [{ typ: 'karta', castka: '30.00', vraceno: 'x' }] })],
    ['quantity', makeReceipt({ polozky: [makeItem({ mnozstvi: 'x' })] })],
    ['unit price', makeReceipt({ polozky: [makeItem({ cena_za_jednotku: 'x' })] })],
    [
      'recap base',
      makeReceipt({ dph_rekapitulace: [{ sazba: 12, zaklad: 'x', dph: '3.21', celkem: '30.00' }] }),
    ],
    [
      'recap VAT',
      makeReceipt({ dph_rekapitulace: [{ sazba: 12, zaklad: '26.79', dph: 'x', celkem: '30.00' }] }),
    ],
    [
      'recap total',
      makeReceipt({ dph_rekapitulace: [{ sazba: 12, zaklad: '26.79', dph: '3.21', celkem: 'x' }] }),
    ],
  ])('%s', (_name, t) => {
    expect(unreadable(t)).toHaveLength(1);
  });

  it('an unreadable recap amount skips the row check and raises no other finding', () => {
    const t = makeReceipt({
      dph_rekapitulace: [{ sazba: 12, zaklad: '26.79', dph: 'x', celkem: '30.00' }],
    });
    const result = validate(t, TODAY);
    expect(result.findings.map((f) => f.check)).toEqual(['necitelna_castka']);
    expect(result.skipped).toEqual(expect.arrayContaining(['dph_radek']));
  });

  it('the same wrong text in two different items gives two findings', () => {
    const t = makeReceipt({
      celkem: '60.00',
      k_uhrade: '60.00',
      platby: cardPayment('60.00'),
      polozky: [makeItem({ cena: 'x' }), makeItem({ cena: 'x' })],
    });
    expect(unreadable(t)).toHaveLength(2);
  });

  it('items that repeat the same sequence number still give separate findings', () => {
    const t = makeReceipt({ polozky: [makeItem({ cena: 'x' }), makeItem({ cena: 'x' })] });
    expect(unreadable(t)).toHaveLength(2);
  });
});

describe('validate: details the model could not read', () => {
  it('each recorded detail becomes an error finding', () => {
    const t = makeReceipt({ necitelne_udaje: ['Položka 1, název: očekáván text.', 'Datum: očekáván text.'] });
    const findings = validate(t, TODAY).findings;
    expect(findings.map((f) => [f.check, f.severity, f.text])).toEqual([
      ['necitelny_udaj', 'error', 'Položka 1, název: očekáván text.'],
      ['necitelny_udaj', 'error', 'Datum: očekáván text.'],
    ]);
  });

  it('an item without a name is described by its position', () => {
    const t = makeReceipt({ polozky: [makeItem({ nazev: null, ean: '8590000000009' })] });
    const finding = validate(t, TODAY).findings.find((f) => f.check === 'ean');
    expect(finding?.text).toContain('8590000000009');
  });
});
