import { CATEGORIES, normalizeCategory } from './categories';

describe('CATEGORIES', () => {
  it('holds the 18 closed-domain values, ostatni last', () => {
    expect(CATEGORIES).toEqual([
      'potraviny/pecivo',
      'potraviny/uzeniny',
      'potraviny/mlecne',
      'potraviny/maso',
      'potraviny/ovoce-zelenina',
      'potraviny/slane',
      'potraviny/sladke',
      'potraviny/trvanlive',
      'potraviny/vejce',
      'napoje/nealko',
      'napoje/pivo',
      'napoje/alkohol',
      'potraviny/detska-vyziva',
      'obaly/zaloha',
      'drogerie',
      'domacnost',
      'obleceni-obuv',
      'ostatni',
    ]);
  });
});

describe('normalizeCategory', () => {
  it('keeps a known category', () => {
    expect(normalizeCategory('napoje/pivo')).toEqual({ category: 'napoje/pivo', known: true });
  });

  it('lowercases and trims', () => {
    expect(normalizeCategory(' Potraviny/Maso ')).toEqual({
      category: 'potraviny/maso',
      known: true,
    });
  });

  it('maps an unknown category to ostatni and says so', () => {
    expect(normalizeCategory('elektro')).toEqual({ category: 'ostatni', known: false });
    expect(normalizeCategory('')).toEqual({ category: 'ostatni', known: false });
  });

  it('reports the literal ostatni as known', () => {
    expect(normalizeCategory('OSTATNI')).toEqual({ category: 'ostatni', known: true });
  });
});
