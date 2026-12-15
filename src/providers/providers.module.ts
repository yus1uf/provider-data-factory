import { Module } from '@nestjs/common';
import { ProviderRegistry } from '../core/provider/provider-registry';
import { xbyteAdapter } from './xbyte/xbyte.adapter';

/**
 * The only place providers are listed. Onboarding provider #2:
 *   1. src/providers/<id>/<id>.envelopes.ts  (boundary schemas)
 *   2. src/providers/<id>/<id>.adapter.ts    (sources + declarative mappings)
 *   3. add it to ADAPTERS below.
 * Nothing in core/, factory/, catalog/ or queue/ changes.
 */
export const ADAPTERS = [xbyteAdapter];

@Module({
  providers: [{ provide: ProviderRegistry, useFactory: () => new ProviderRegistry(ADAPTERS) }],
  exports: [ProviderRegistry],
})
export class ProvidersModule {}
