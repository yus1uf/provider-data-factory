import { z } from 'zod';

/**
 * Boundary schemas for xbyte's raw exports. They pin down the STRUCTURE the
 * mappings walk (arrays where we unwind, the fields that carry identity) and
 * deliberately stay lenient on element contents: per-element problems are
 * caught by the mapping so they quarantine one element, not the document.
 * `.passthrough()` everywhere: the provider adds fields between exports.
 */

const element = z.record(z.unknown());

const envelopeBase = {
  domain: z.string().min(1),
  statusCode: z.number().int(),
  createdAt: z.date(),
};

export const LocationsEnvelope = z
  .object({
    ...envelopeBase,
    payload: z.object({ results: z.array(element) }).passthrough(),
  })
  .passthrough();

export const RestaurantsEnvelope = z
  .object({
    ...envelopeBase,
    params: z
      .object({
        areaId: z.union([z.string(), z.number()]),
        areaSlug: z.string().optional(),
        page_no: z.number().optional(),
      })
      .passthrough(),
    payload: z
      .object({
        results: z.array(element).optional(),
        error: z.string().optional(),
        'Page Error Message': z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough();

export const MenusEnvelope = z
  .object({
    ...envelopeBase,
    params: z.object({ restaurant_url: z.string().url() }).passthrough(),
    payload: z
      .object({
        results: z
          .array(
            z
              .object({
                category: z.array(z.object({ items: z.array(element) }).passthrough()).optional(),
              })
              .passthrough(),
          )
          .optional(),
        Message: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough();

export type LocationsRaw = z.infer<typeof LocationsEnvelope>;
export type RestaurantsRaw = z.infer<typeof RestaurantsEnvelope>;
export type MenusRaw = z.infer<typeof MenusEnvelope>;
