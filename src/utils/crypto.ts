import crypto from 'crypto';

const DEFAULT_IP_HASH_SECRET = 'stormsale-dev-ip-hash-secret';

export function getUtcDateKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function getDailySalt(date: Date = new Date(), serverSecret?: string): string {
  const secret = serverSecret || process.env.IP_HASH_SECRET || DEFAULT_IP_HASH_SECRET;
  const dateKey = getUtcDateKey(date);
  return crypto
    .createHmac('sha256', secret)
    .update(`stormsale:ip-salt:${dateKey}`)
    .digest('hex');
}

export function normalizeClientIp(rawIp: string): string {
  const firstHop = rawIp.split(',')[0]?.trim() || '127.0.0.1';
  return firstHop.replace(/^::ffff:/i, '').toLowerCase();
}

export function hashClientIp(
  rawIp: string,
  options?: { date?: Date; serverSecret?: string }
): string {
  const normalizedIp = normalizeClientIp(rawIp);
  const dailySalt = getDailySalt(options?.date, options?.serverSecret);
  return crypto
    .createHmac('sha256', dailySalt)
    .update(normalizedIp)
    .digest('hex');
}
