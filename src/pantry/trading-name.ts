// A bank writes a customer the short way: "ATELIERS MORVAN" for "Ateliers Morvan
// SARL", "MULLER" for "Müller". The legal form and the accents say nothing about
// who it is, so a comparison leaves them out.
const LEGAL_FORM = new Set('LTD LIMITED LLP LP LLC INC INCORPORATED CORP CORPORATION CO COMPANY PLC CIC PTY GMBH MBH AG KG UG OHG EK SARL SAS SASU SA EURL BV NV AB AS APS OY OYJ SRL SPA SL SLU LDA'.split(' '))

const words = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean)

/** Letters and digits only, in capitals and without accents. */
export const plain = (value: string) => words(value).join('')

/** Whether a bank's words name this business: its full name in any spacing, or
 * the name without its legal form as whole words, so Paper Co is not PAPERCHASE. */
export function namesBusiness(name: string, said: string) {
  const full = plain(name)
  if (full.length >= 3 && plain(said).includes(full)) return true
  const short = words(name)
  while (short.length > 1 && LEGAL_FORM.has(short.at(-1)!)) short.pop()
  return short.join('').length >= 5 && ` ${words(said).join(' ')} `.includes(` ${short.join(' ')} `)
}
