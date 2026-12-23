/**
 * Text written by another agent, for a line of its own: no line breaks or control characters, at
 * most `max` characters. It can then not pose as another line of the output it is placed in.
 */
export function oneLine(text: string, max: number): string {
  return text.replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, max);
}
