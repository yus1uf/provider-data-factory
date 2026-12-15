import { ConfigError, loadConfig } from './app-config';

const valid = {
  MONGO_RAW_URI: 'mongodb://localhost:27017',
  MONGO_DOMAIN_URI: 'mongodb://localhost:27017',
  REDIS_URL: 'redis://localhost:6379',
};

describe('loadConfig', () => {
  it('applies defaults and coerces numbers', () => {
    const c = loadConfig({ ...valid, BATCH_SIZE: '250' });
    expect(c.BATCH_SIZE).toBe(250);
    expect(c.MONGO_RAW_DB).toBe('provider_raw');
    expect(c.APP_ROLE).toBe('all');
  });

  it('refuses to boot on bad configuration, listing every problem', () => {
    expect(() => loadConfig({ ...valid, REDIS_URL: 'localhost', WORKER_CONCURRENCY: '0' })).toThrow(ConfigError);
    try {
      loadConfig({ REDIS_URL: 'localhost' });
    } catch (e) {
      expect((e as Error).message).toMatch(/MONGO_RAW_URI/);
      expect((e as Error).message).toMatch(/REDIS_URL/);
    }
  });
});
