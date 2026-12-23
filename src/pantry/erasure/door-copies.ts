// The door keeps what the owner was shown and any saved arguments of a held or
// reviewed call. Those hold the contact as an agent typed it, in any capitals,
// inside longer text, and in the file the call would attach.
import type { Data } from '../core'
import { scrub } from './personal'

const LETTER = '[\\p{L}\\p{N}]'
// The owner reads an address of several lines as one, so any space stands for any other.
const typed = (value: string) => new RegExp(`(?<!${LETTER})${value.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}(?!${LETTER})`, 'giu')

function fileText(base64: string) {
  try { return new TextDecoder().decode(Uint8Array.from(atob(base64), ch => ch.charCodeAt(0))) }
  catch { return '' } // Not a file: refused arguments, or one an earlier erasure cleared.
}

/** The saved copy without these values. The file goes with them when the call or the file names the contact. */
export function scrubDoorCopy(before: Data, values: string[], marker: string): Data {
  const names = values.map(typed)
  const clean = (value: unknown): unknown => typeof value === 'string' ? names.reduce((text, name) => text.replace(name, () => marker), value)
    : Array.isArray(value) ? value.map(clean)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, v]) => [key, key === 'base64' ? v : clean(v)])) : value
  const after = clean(scrub(before, values, marker)) as Data
  const file = after.args?.source ?? after.args
  if (typeof file?.base64 !== 'string') return after
  const text = fileText(file.base64)
  if (JSON.stringify(after) !== JSON.stringify(before) || names.some(name => text.search(name) >= 0)) file.base64 = marker
  return after
}
