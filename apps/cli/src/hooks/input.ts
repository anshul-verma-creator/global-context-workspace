export type Json = Record<string, unknown>;

export function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export function parse(rawInput: string): Json {
  const input: unknown = JSON.parse(rawInput);
  if (!isRecord(input)) throw new Error('the hook input is not a JSON object');
  return input;
}
