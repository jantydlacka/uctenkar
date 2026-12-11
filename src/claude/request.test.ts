import { fromModel } from '../core/transcript';
import { buildRequest, MODEL, RECEIPT_SCHEMA, SYSTEM_PROMPT } from './request';

type Schema = {
  type?: string;
  enum?: string[];
  anyOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: Schema;
};

const root: Schema = RECEIPT_SCHEMA;

const nodes = (schema: Schema): Schema[] => [
  schema,
  ...Object.values(schema.properties ?? {}).flatMap(nodes),
  ...(schema.items ? nodes(schema.items) : []),
  ...(schema.anyOf ?? []).flatMap(nodes),
];

// An answer the schema allows: every list has one element, every nullable field its value or null.
const sample = (schema: Schema, nullable: 'value' | 'null'): unknown => {
  if (schema.anyOf) return nullable === 'null' ? null : sample(schema.anyOf[0], nullable);
  if (schema.enum) return schema.enum[0];
  switch (schema.type) {
    case 'object':
      return Object.fromEntries(
        Object.entries(schema.properties ?? {}).map(([key, value]) => [key, sample(value, nullable)]),
      );
    case 'array':
      return [sample(schema.items ?? {}, nullable)];
    case 'integer':
      return 1;
    case 'boolean':
      return true;
    default:
      return '1';
  }
};

const nullPaths = (value: unknown, path = ''): string[] => {
  if (value === null) return [path];
  if (typeof value !== 'object') return [];
  return Object.entries(value as object).flatMap(([key, inner]) => nullPaths(inner, `${path}/${key}`));
};

describe('schema', () => {
  it('requires every field and allows no others', () => {
    const objects = nodes(root).filter((node) => node.type === 'object');
    expect(objects).toHaveLength(7);
    for (const { properties, required, additionalProperties } of objects) {
      expect(required).toEqual(Object.keys(properties ?? {}));
      expect(additionalProperties).toBe(false);
    }
  });

  it('schema has at most 16 nullable fields', () => {
    const nullable = nodes(root).filter((node) => node.anyOf?.some(({ type }) => type === 'null'));
    expect(nullable).toHaveLength(3);
    expect(nodes(root).filter((node) => node.anyOf)).toHaveLength(3);
  });

  it('names the fields the way the transcript reads them', () => {
    const transcript = fromModel(sample(root, 'value'));
    expect(transcript).toMatchObject({ necitelne_udaje: [] });
    expect(nullPaths(transcript)).toEqual(['/polozky/0/kategorie_neznama']);
  });

  it.each(['typ', 'kategorie'])('offers only a %s the transcript knows', (field) => {
    const itemSchema = root.properties?.polozky.items ?? {};
    const values = itemSchema.properties?.[field].enum ?? [];
    expect(values.length).toBeGreaterThan(1);
    const items = values.map((value, index) => ({
      ...(sample(itemSchema, 'value') as object),
      poradi: index + 1,
      [field]: value,
    }));
    const transcript = fromModel({ ...(sample(root, 'value') as object), polozky: items });
    expect(transcript).toMatchObject({
      necitelne_udaje: [],
      polozky: values.map((value) => ({ [field]: value, kategorie_neznama: null })),
    });
  });

  it('offers clothes and shoes, and tells the model when to use them', () => {
    expect(root.properties?.polozky.items?.properties?.kategorie.enum).toContain('obleceni-obuv');
    expect(SYSTEM_PROMPT).toMatch(/obleceni-obuv for clothes and shoes/);
  });

  it('knows returned bottles as a payment', () => {
    expect(root.properties?.platby.items?.properties?.typ.enum).toContain('vykup_lahvi');
  });

  it('has VAT rates as whole numbers', () => {
    const summary = root.properties?.dph_rekapitulace.anyOf?.[0];
    expect(summary?.items?.properties?.sazba).toEqual({ type: 'integer' });
    const discount = root.properties?.slevy_dokladu.items;
    const item = root.properties?.polozky.items;
    for (const schema of [discount, item]) {
      expect(schema?.properties?.dph_sazba.anyOf).toEqual([{ type: 'integer' }, { type: 'null' }]);
    }
  });

  it('allows null only where the transcript takes it', () => {
    const transcript = fromModel(sample(root, 'null'));
    expect(transcript).toMatchObject({ necitelne_udaje: [] });
    expect(nullPaths(transcript)).toEqual([
      '/polozky/0/dph_sazba',
      '/polozky/0/kategorie_neznama',
      '/slevy_dokladu/0/dph_sazba',
      '/dph_rekapitulace',
    ]);
  });
});

describe('buildRequest', () => {
  it('photos keep their order', () => {
    const { messages } = buildRequest(['AAA', 'BBB', 'CCC']);
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe('user');
    const image = (data: string) => ({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data },
    });
    expect(messages[0].content).toEqual([
      image('AAA'),
      image('BBB'),
      image('CCC'),
      { type: 'text', text: expect.any(String) },
    ]);
  });

  it('has exactly the agreed parameters', () => {
    const { messages, ...rest } = buildRequest(['AAA']);
    expect(rest).toEqual({
      model: MODEL,
      max_tokens: 32000,
      stream: true,
      system: SYSTEM_PROMPT,
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: RECEIPT_SCHEMA } },
    });
    expect(MODEL).toBe('claude-opus-5-5');
  });
});
