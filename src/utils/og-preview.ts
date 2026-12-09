const SOCIAL_CRAWLER_PATTERN =
  /(telegrambot|twitterbot|discordbot|slackbot|facebookexternalhit|facebot|linkedinbot|whatsapp|pinterest|skypeuripreview|embedly)/i;

export interface OpenGraphPreviewInput {
  title: string;
  description: string;
  imageUrl?: string;
  targetUrl: string;
  siteName?: string;
}

export function isSocialCrawler(userAgent: string | undefined): boolean {
  if (!userAgent) return false;
  return SOCIAL_CRAWLER_PATTERN.test(userAgent);
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderOpenGraphPreviewHtml(input: OpenGraphPreviewInput): string {
  const title = escapeHtml(input.title || 'StormSale Campaign');
  const description = escapeHtml(input.description || 'Verified affiliate campaign on StormSale');
  const targetUrl = escapeHtml(input.targetUrl);
  const siteName = escapeHtml(input.siteName || 'StormSale');
  const imageTag = input.imageUrl
    ? `\n    <meta property="og:image" content="${escapeHtml(input.imageUrl)}" />\n    <meta name="twitter:image" content="${escapeHtml(input.imageUrl)}" />`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${title}</title>
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="${siteName}" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />
    <meta property="og:url" content="${targetUrl}" />${imageTag}
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${title}" />
    <meta name="twitter:description" content="${description}" />
    <meta http-equiv="refresh" content="0;url=${targetUrl}" />
  </head>
  <body>
    <p>Redirecting to <a href="${targetUrl}">${title}</a>...</p>
  </body>
</html>`;
}
