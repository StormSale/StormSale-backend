import { z } from 'zod';
import { badRequest } from './errors';

/** Pagination query: ?limit=1..100 (default 50) & ?cursor=<id of last item>. */
export const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).optional(),
});

export function paginate<T extends { id: string }>(items: T[], limit: number) {
  const hasMore = items.length > limit;
  const page = hasMore ? items.slice(0, limit) : items;
  return { items: page, nextCursor: hasMore ? page[page.length - 1].id : null };
}

/** Parses a route parameter with a zod schema, reporting a 400 on failure. */
export function param<T>(schema: z.ZodType<T>, value: unknown, name: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw badRequest(`Invalid path parameter "${name}"`, parsed.error.issues[0]?.message);
  return parsed.data;
}

/** http(s) URL only — rejects javascript:, data:, file:, ftp: and other schemes. */
export const httpUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .url()
  .refine((value) => /^https?:\/\//i.test(value), { message: 'URL must use http or https' });
