import { ObjectId } from 'mongodb';
import { normalise, normaliseValue } from './normalise';

describe('normalise stage', () => {
  it('collapses CR/LF and trailing whitespace found in item names ("Asparagus with Prawns\\r\\n", "Karahi ")', () => {
    expect(normaliseValue('Asparagus with Prawns\r\n')).toBe('Asparagus with Prawns');
    expect(normaliseValue('Karahi ')).toBe('Karahi');
    expect(normaliseValue('  Chicken \t  Tikka  ')).toBe('Chicken Tikka');
  });

  it('treats empty and whitespace-only strings as missing', () => {
    expect(normaliseValue('')).toBeNull();
    expect(normaliseValue('   ')).toBeNull();
  });

  it('applies Unicode NFC so visually equal names compare equal', () => {
    const decomposed = 'Café';
    expect(normaliseValue(decomposed)).toBe('Café');
  });

  it('recurses into objects and arrays but leaves Dates, ObjectIds and numbers alone', () => {
    const id = new ObjectId();
    const date = new Date('2026-09-14T04:59:25.739Z');
    const out = normaliseValue({ _id: id, createdAt: date, n: 4.4, items: [{ name: ' a ' }] }) as any;
    expect(out._id).toBe(id);
    expect(out.createdAt).toBe(date);
    expect(out.n).toBe(4.4);
    expect(out.items[0].name).toBe('a');
  });

  it('is pure: the input document is not mutated', () => {
    const raw = { payload: { name: ' x ' } };
    const out = normalise({ sourceId: '1', raw });
    expect(raw.payload.name).toBe(' x ');
    expect((out.raw as any).payload.name).toBe('x');
  });
});
