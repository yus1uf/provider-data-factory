import { DependencyError } from '../core/errors';
import { decideOnFailure } from './retry-policy';

const ctx = (attempt: number) => ({ jobId: 'j', attempt, maxAttempts: 3 });

describe('decideOnFailure', () => {
  it('retries a broken dependency until attempts run out, then dead-letters', () => {
    const e = new DependencyError('mongo', 'connection reset');
    expect(decideOnFailure(e, ctx(1))).toEqual({ action: 'retry' });
    expect(decideOnFailure(e, ctx(2))).toEqual({ action: 'retry' });
    expect(decideOnFailure(e, ctx(3))).toEqual({ action: 'dead-letter', unrecoverable: false });
  });

  it('does not retry bugs: dead-letters immediately', () => {
    expect(decideOnFailure(new TypeError('x is undefined'), ctx(1))).toEqual({ action: 'dead-letter', unrecoverable: true });
  });
});
