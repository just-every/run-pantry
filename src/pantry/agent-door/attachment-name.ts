// The name a file is saved and attached under: plain letters, digits, dots, dashes and
// underscores, at most 120 characters with its ending, never hidden and never a folder.
const LONGEST = 120

/**
 * Turns a document's own PDF name into one that every mail tool takes. A number may hold any character, so what
 * is left of it can be empty (then `kind` names the file) or the same for two documents: `taken` keeps those apart.
 */
export function attachmentName(pdfName: string, kind: string, taken: Set<string>) {
  const [, number, copy = ''] = /^(.*?)(-copy)?(?:\.pdf)?$/s.exec(pdfName)!
  const plain = number.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._-]+|[._-]+$/g, '') || kind
  for (let n = 1; ; n++) {
    const ending = `${copy}${n > 1 ? `-${n}` : ''}.pdf`, name = plain.slice(0, LONGEST - ending.length) + ending
    // Many disks do not tell capitals apart.
    if (taken.has(name.toLowerCase())) continue
    taken.add(name.toLowerCase())
    return name
  }
}
