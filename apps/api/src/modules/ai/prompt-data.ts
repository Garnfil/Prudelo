export function redactPromptText(text: string) {
  return text
    .replace(/\b(?:sk-(?:proj-)?[\w-]{16,}|ya29\.[\w-]{16,}|Bearer\s+[\w.-]{12,})/gi, '[redacted]')
    .replace(
      /\b(api[_ -]?key|password|access[_ -]?token|refresh[_ -]?token|pin|otp|account number)\s*[:=]\s*[^\s,;]+/gi,
      '$1: [redacted]',
    )
    .replace(/(?<![\p{L}\p{N}])(?:\d[ -]?){12,18}\d(?![\p{L}\p{N}])/gu, '[redacted]');
}

export function promptJson(data: unknown) {
  return JSON.stringify(data, (_key, value: unknown) =>
    typeof value === 'string' ? redactPromptText(value) : value,
  );
}

export function hasFigures(text: string) {
  return /[\p{N}\p{Sc}]|\b(?:zero|hundred|thousand|million|billion|trillion|centavos?|pesos?)\b/iu.test(
    text,
  );
}
