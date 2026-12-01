// The IRS publishes column layouts by year. The portal itself supplies the
// CSV header, which can differ in punctuation from the formatting guides.
// https://www.irs.gov/filing/e-file-information-returns-with-iris
import { requireThat } from './core'
import { csvRows } from './statement-files'

export const IRIS_NEC_YEARS = [2022, 2023, 2024, 2025] as const

const payer = [
  'Form Type', 'Tax Year', 'Payer TIN Type', 'Payer Taxpayer ID Number',
  'Payer Name Type', 'Payer Business or Entity Name Line 1', 'Payer Business or Entity Name Line 2',
  'Payer First Name', 'Payer Middle Name', 'Payer Last Name (Surname)', 'Payer Suffix',
  'Payer Country', 'Payer Address Line 1', 'Payer Address Line 2', 'Payer City/Town',
  'Payer State/Province/Territory', 'Payer ZIP/Postal Code', 'Payer Phone Type', 'Payer Phone',
]
const recipient = [
  'Recipient TIN Type', 'Recipient Taxpayer ID Number',
  'Recipient Name Type', 'Recipient Business or Entity Name Line 1', 'Recipient Business or Entity Name Line 2',
  'Recipient First Name', 'Recipient Middle Name', 'Recipient Last Name (Surname)', 'Recipient Suffix',
  'Recipient Country', 'Recipient Address Line 1', 'Recipient Address Line 2', 'Recipient City/Town',
  'Recipient State/Province/Territory', 'Recipient ZIP/Postal Code',
]
const states = [1, 2].flatMap(n => [`State ${n}`, `State ${n} - State Tax Withheld`, `State ${n} - State/Payer state number`,
  `State ${n} - State income`, `State ${n} - Local income tax withheld`, `State ${n} - Special Data Entries`])

const canonical = (header: string) => header.trim().toLowerCase()
  .replace(/[,*]/g, '').replace(/\s+/g, ' ')
  .replace(/^(combined federal\/state filing)( \(cf\/sf\))?( check all states that apply\.?)?$/, '$1')
const csvHeader = /^(?:"(?:[^"]|"")*"|[^",\r\n]*)(?:,(?:"(?:[^"]|"")*"|[^",\r\n]*))*$/

export function irisNecHeader(template: unknown, year: number) {
  requireThat(typeof template === 'string' && template.length > 0 && template.length <= 8192,
    'Upload the blank IRS 1099-NEC CSV template (up to 8 KB)', 409)
  // Keep the original quoting and any line breaks inside a quoted heading.
  let end = 0, quoted = false
  for (; end < template.length; end++) {
    const char = template[end]
    if (char === '"') quoted = !quoted
    if (!quoted && (char === '\r' || char === '\n')) break
  }
  const line = template.slice(0, end)
  requireThat(csvHeader.test(line.replace(/^\uFEFF/, '')),
    'The IRS template header must be a valid CSV record', 409)
  const [header] = csvRows(line)
  const fields = [
    ...payer, ...recipient, 'Office Code', 'Form Account Number', '2nd TIN Notice',
    'Box 1 - Nonemployee Compensation',
    'Box 2 - Payer made direct sales totaling $5,000 or more of consumer products to a recipient for resale',
    ...(year === 2025 ? ['Box 3 - Excess golden parachute payments'] : []),
    'Box 4 - Federal income tax withheld', 'Combined Federal/State Filing', ...states,
  ]
  requireThat(header?.length === fields.length && fields.every((name, index) => canonical(header[index]) === canonical(name)),
    `Use the IRS Taxpayer Portal 1099-NEC CSV template for tax year ${year}`, 409)
  // Some downloads prefill the first two cells. Require a blank template
  // aside from those defaults and check the tax year when the IRS includes it.
  requireThat(csvRows(template.slice(end)).every(([form, taxYear, ...rest]) => (!form || form === '1099-NEC') &&
    (!taxYear || taxYear === String(year)) && rest.every(value => !value.trim())),
  `Upload a blank 1099-NEC template for tax year ${year}`, 409)
  return { line, hasBox3: year === 2025 }
}
