/**
 * Standard application, infrastructure, and protocol routing slugs that
 * cannot be claimed as custom affiliate short links.
 */
export const RESERVED_SLUGS: readonly string[] = [
  'about', 'account', 'accounts', 'activate', 'admin', 'administrator',
  'affiliate', 'affiliates', 'analytics', 'api', 'app', 'apps', 'assets',
  'auth', 'authorize', 'billing', 'blog', 'bot', 'callback', 'campaign',
  'campaigns', 'cdn', 'changelog', 'checkout', 'click', 'clicks', 'config',
  'confirm', 'connect', 'console', 'contact', 'contracts', 'conversion',
  'conversions', 'cookie', 'cookies', 'create', 'cron', 'css', 'dashboard',
  'data', 'debug', 'delete', 'dev', 'developer', 'developers', 'docs',
  'documentation', 'download', 'downloads', 'edit', 'email', 'env', 'error',
  'errors', 'events', 'explore', 'export', 'faq', 'favicon', 'feed', 'files',
  'forgot', 'fraud', 'graphql', 'health', 'healthz', 'help', 'home', 'hook',
  'hooks', 'horizon', 'images', 'img', 'import', 'index', 'info', 'internal',
  'invite', 'invoice', 'invoices', 'jobs', 'join', 'js', 'keys', 'legal',
  'link', 'links', 'live', 'login', 'logout', 'mail', 'manage', 'media',
  'metrics', 'me', 'new', 'news', 'notifications', 'oauth', 'onboarding',
  'openapi', 'org', 'organization', 'organizations', 'orgs', 'password',
  'pay', 'payment', 'payments', 'payout', 'payouts', 'ping', 'portal',
  'pricing', 'privacy', 'profile', 'public', 'r', 'ready', 'readyz',
  'redirect', 'referral', 'referrals', 'register', 'reports', 'reset',
  'robots', 'root', 's', 'search', 'security', 'service', 'services',
  'session', 'settings', 'setup', 'share', 'short', 'shortlink', 'shortlinks',
  'signin', 'signout', 'signup', 'sitemap', 'soroban', 'static', 'stats',
  'status', 'stellar', 'stormsale', 'support', 'swagger', 'sys', 'system',
  'team', 'teams', 'terms', 'test', 'token', 'tokens', 'tracking', 'u',
  'update', 'upload', 'uploads', 'user', 'users', 'v1', 'v2', 'verify',
  'wallet', 'wallets', 'webhook', 'webhooks', 'well-known', 'widget', 'www',
];

export const RESERVED_SLUG_SET: ReadonlySet<string> = new Set(RESERVED_SLUGS);

export function isReservedSlug(slug: string): boolean {
  return RESERVED_SLUG_SET.has(slug.trim().toLowerCase());
}
