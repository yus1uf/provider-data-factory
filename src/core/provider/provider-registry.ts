import { InvalidRequestError } from '../errors';
import type { ProviderAdapter, SourceSpec } from './provider-adapter';

/** Lookup of registered adapters. The only place providers are enumerated. */
export class ProviderRegistry {
  private readonly byId: Map<string, ProviderAdapter>;

  constructor(adapters: ProviderAdapter[]) {
    this.byId = new Map(adapters.map((a) => [a.id, a]));
    for (const a of adapters) {
      const names = new Set<string>();
      for (const s of a.sources) {
        if (names.has(s.name)) throw new Error(`provider ${a.id}: duplicate source name ${s.name}`);
        names.add(s.name);
      }
    }
  }

  ids(): string[] {
    return [...this.byId.keys()];
  }

  get(id: string): ProviderAdapter {
    const adapter = this.byId.get(id);
    if (!adapter) throw new InvalidRequestError(`unknown provider "${id}" (known: ${this.ids().join(', ')})`);
    return adapter;
  }

  source(providerId: string, sourceName: string): SourceSpec {
    const adapter = this.get(providerId);
    const source = adapter.sources.find((s) => s.name === sourceName);
    if (!source) {
      throw new InvalidRequestError(
        `provider "${providerId}" has no source "${sourceName}" (known: ${adapter.sources.map((s) => s.name).join(', ')})`,
      );
    }
    return source;
  }
}
