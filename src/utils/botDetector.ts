export interface BotDetectionResult {
  isBot: boolean;
  matchedPattern: string | null;
}

const BOT_PATTERNS: ReadonlyArray<{ name: string; regex: RegExp }> = [
  { name: 'Googlebot', regex: /googlebot|adsbot-google|mediapartners-google|google-inspectiontool/i },
  { name: 'Twitterbot', regex: /twitterbot/i },
  { name: 'FacebookExternalHit', regex: /facebookexternalhit|facebot|meta-externalagent/i },
  { name: 'Bingbot', regex: /bingbot|msnbot|adidxbot/i },
  { name: 'Slackbot', regex: /slackbot|slack-imgproxy/i },
  { name: 'Discordbot', regex: /discordbot/i },
  { name: 'LinkedInBot', regex: /linkedinbot/i },
  { name: 'TelegramBot', regex: /telegrambot/i },
  { name: 'WhatsApp', regex: /whatsapp/i },
  { name: 'Applebot', regex: /applebot/i },
  { name: 'DuckDuckBot', regex: /duckduckbot/i },
  { name: 'Baiduspider', regex: /baiduspider/i },
  { name: 'YandexBot', regex: /yandex(bot|images|media)/i },
  { name: 'AhrefsSemrush', regex: /ahrefsbot|semrushbot|mj12bot|dotbot|petalbot|bytespider|gptbot|claudebot|ccbot/i },
  { name: 'CLIHttpClient', regex: /^(curl|wget|httpie|python-requests|python-urllib|go-http-client|java\/|axios\/|node-fetch|undici|libwww-perl|okhttp|scrapy)/i },
  { name: 'HeadlessBrowser', regex: /headlesschrome|phantomjs|puppeteer|playwright|selenium|lighthouse/i },
  { name: 'GenericCrawler', regex: /\b(bot|crawler|spider|scraper|slurp|archiver|fetcher|indexer)\b/i },
];

export function detectBot(userAgent?: string | null): BotDetectionResult {
  if (!userAgent || typeof userAgent !== 'string') {
    return { isBot: false, matchedPattern: null };
  }
  const normalized = userAgent.trim();
  if (!normalized) {
    return { isBot: false, matchedPattern: null };
  }
  for (const { name, regex } of BOT_PATTERNS) {
    if (regex.test(normalized)) {
      return { isBot: true, matchedPattern: name };
    }
  }
  return { isBot: false, matchedPattern: null };
}

export function isBotUserAgent(userAgent?: string | null): boolean {
  return detectBot(userAgent).isBot;
}
