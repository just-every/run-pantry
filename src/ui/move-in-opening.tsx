// What the person signing off a move compares with the old books: every opening
// balance, then the open items and each bank against it.
import { dateText } from './display-time'
import { Card, Table, moneyText, type D } from './kit'

const sideText = (s: D) => s.credits ? `${s.items} open, ${moneyText(s.open)} less ${moneyText(s.credits)} of credits` : `${s.items} open, ${moneyText(s.open)}`
const bankText = (b: D) => `Statement of ${dateText(b.statementDate)}: ${moneyText(b.statementBalance)}${b.itemsToClear ? `, and ${moneyText(b.toClear)} not on it yet` : ''}`

export function OpeningBalances({ opening, cutoverDate }: { opening: D; cutoverDate: string }) {
  const { trialBalance, totals, receivables, payables, banks } = opening
  return <Card title={`Opening balances on ${dateText(cutoverDate)}`}>
    <p>Compare each line with the old books’ trial balance for that day before you sign off.</p>
    <Table heads={['Account', 'Debit', 'Credit']} figures={[1, 2]}>
      {[...trialBalance.map((a: D) => <tr key={a.accountId}><td>{a.code} {a.name}</td><td className="fig">{a.debit ? moneyText(a.debit) : ''}</td><td className="fig">{a.credit ? moneyText(a.credit) : ''}</td></tr>),
        <tr key="total" className="total"><td>Total</td><td className="fig">{moneyText(totals.debit)}</td><td className="fig">{moneyText(totals.credit)}</td></tr>]}
    </Table>
    <Table heads={['Behind it', 'What came in', 'Opening balance']} figures={[2]}>
      <tr><td>Customers owe</td><td>{sideText(receivables)}</td><td className="fig">{moneyText(receivables.trialBalance)}</td></tr>
      <tr><td>Owed to vendors</td><td>{sideText(payables)}</td><td className="fig">{moneyText(payables.trialBalance)}</td></tr>
      {banks.map((b: D) => <tr key={b.id}><td>{b.name}</td><td>{bankText(b)}</td><td className="fig">{moneyText(b.books)}</td></tr>)}
    </Table>
  </Card>
}
