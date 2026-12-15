import { z } from 'zod';

export const CreateRunSchema = z
  .object({
    provider: z.string().min(1).default('xbyte'),
    /** Subset of the provider's sources, e.g. ["menus"]. Default: all. */
    sources: z.array(z.string().min(1)).min(1).optional(),
    /** Max documents per source — handy for a smoke run. */
    limit: z.number().int().positive().optional(),
    batchSize: z.number().int().min(1).max(10_000).optional(),
  })
  .strict();
export type CreateRunRequest = z.infer<typeof CreateRunSchema>;

export const ErrorsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(500).default(50),
    kind: z.enum(['failed', 'skipped']).optional(),
  })
  .strict();
export type ErrorsQuery = z.infer<typeof ErrorsQuerySchema>;
