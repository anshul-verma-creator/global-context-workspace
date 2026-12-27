/**
 * Time utilities.
 * All timestamps in this system are Unix milliseconds (number).
 */

/**
 * Current time in Unix milliseconds.
 */
export function nowMs(): number {
  return Date.now();
}
