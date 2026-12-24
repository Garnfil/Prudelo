import type { MailMessage } from './provider.js';
export function minimize(text: string) {
  return text
    .replace(/https?:\/\/[^\s<>]+/gi, '[link removed]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email removed]')
    .replace(/\b(?:\+?63|0)9\d{9}\b/g, '[phone masked]')
    .replace(/\b\d{8,}\b/g, '[identifier masked]')
    .replace(
      /((?:account(?: number)?|card(?: number| ending(?: in)?)|reference(?: number| no\.?| id)?|ref(?:erence)?(?: no\.?| number)?|confirmation(?: number)?|transaction(?: ref(?: no\.?)?| number| id)|instruction id)\s*:?\s*\n\s*)[A-Z0-9*-]{3,}/gi,
      '$1[identifier masked]',
    )
    .replace(
      /((?:transfer from|transfer to|pay from|pay to|load from|merchant username)\s*:?\s*\n\s*)[^\n]+/gi,
      '$1[detail masked]',
    )
    .replace(
      /((?:account(?: number)?|card(?: number| ending(?: in)?)|reference(?: number| no\.?| id)?|ref(?:erence)?(?: no\.?| number)?|confirmation(?: number)?|transaction(?: ref(?: no\.?)?| number| id)|instruction id)\s*[:#]\s*)[A-Z0-9*-]{3,}/gi,
      '$1[identifier masked]',
    )
    .replace(
      /((?:transfer from|transfer to|pay from|pay to|load from|merchant username)\s*:\s*)[^\n]+/gi,
      '$1[detail masked]',
    )
    .split('')
    .filter(
      (char) =>
        char === '\n' ||
        char === '\r' ||
        char === '\t' ||
        (char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127),
    )
    .join('')
    .trim();
}
function entities(text: string) {
  return text.replace(/&(?:amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[\da-f]{1,6});/gi, (value) => {
    const named: Record<string, string> = {
      '&amp;': '&',
      '&lt;': '<',
      '&gt;': '>',
      '&quot;': '"',
      '&apos;': "'",
      '&nbsp;': ' ',
    };
    if (named[value.toLowerCase()]) return named[value.toLowerCase()]!;
    const point = value.toLowerCase().startsWith('&#x')
      ? parseInt(value.slice(3, -1), 16)
      : parseInt(value.slice(2, -1), 10);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : ' ';
  });
}
export function normalizeMessage(message: MailMessage) {
  let count = 0,
    bytes = 0,
    unsupported = false;
  const plain: string[] = [],
    html: string[] = [];
  function walk(part: NonNullable<MailMessage['payload']>, depth = 0) {
    if (++count > 100 || depth > 12) {
      unsupported = true;
      return;
    }
    if (
      part.filename ||
      part.headers?.some(
        (h) =>
          h.name?.toLowerCase() === 'content-disposition' && /^attachment/i.test(h.value ?? ''),
      )
    )
      return;
    const type = part.mimeType ?? '';
    if (type === 'text/plain' || type === 'text/html') {
      const contentType =
        part.headers?.find((h) => h.name?.toLowerCase() === 'content-type')?.value ?? '';
      if (/charset\s*=\s*["']?(?!utf-8\b|us-ascii\b)[\w-]+/i.test(contentType)) {
        unsupported = true;
        return;
      }
      const data = part.body?.data;
      if (data) {
        bytes += data.length;
        if (bytes > 180000) {
          unsupported = true;
          return;
        }
        const value = Buffer.from(data, 'base64url').toString('utf8');
        (type === 'text/plain' ? plain : html).push(value);
      } else if (part.body?.attachmentId) unsupported = true;
    }
    for (const child of (part.parts ?? []).slice(0, 100)) walk(child, depth + 1);
  }
  if (message.payload) walk(message.payload);
  let text = plain.length
    ? plain.join('\n')
    : html
        .map((t) =>
          entities(
            t
              .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
              .replace(/<(?:br|\/p|\/div|\/tr|\/td|\/th)\b[^>]*>/gi, '\n')
              .replace(/<[^>]*>/g, ' '),
          ),
        )
        .join('\n');
  text = text
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  if (!text) unsupported = true;
  const header = (name: string) =>
    message.payload?.headers?.find((h) => h.name?.toLowerCase() === name)?.value ?? '';
  return {
    text: text.slice(0, 60000),
    subject: header('subject').slice(0, 500),
    from: header('from').slice(0, 500),
    unsupported,
  };
}
