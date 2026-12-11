export const CATEGORIES: readonly string[] = [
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
];

/** The fallback when nothing fits; never a choice to remember for an item name. */
export const FALLBACK_CATEGORY = 'ostatni';

export const normalizeCategory = (text: string): { category: string; known: boolean } => {
  const category = text.trim().toLowerCase();
  return CATEGORIES.includes(category)
    ? { category, known: true }
    : { category: FALLBACK_CATEGORY, known: false };
};
