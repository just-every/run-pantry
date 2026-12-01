import { authority, who } from './access'
import { account, SERVICE_CHART } from './accounts'
import type { Command, Context } from './context'
import { requireThat, sha256, text, uid } from './core'
import { all, audit, changed, guard, one, q, run } from './db'
import { recordReportIssue } from './effects/issues'
import { fiscalTrialBalance } from './reports'
import { requireEntity } from './settings'
import { xlsxResponse } from './xlsx'
import { yearBounds } from './year-end-checks'

// 1120S S-Corporation codes from the Thomson Reuters Tax Code Listing.
// Entries marked GoSystem Tax RS only are excluded.
// https://www.thomsonreuters.com/en-us/help/ultratax-cs/integration/tax-code-listing
const ultraTaxCodes = new Set(`
  100 101 102 103 104 105 130 131 150 151 153 154 155 156 200 201 202 203 204 205
  206 207 208 209 210 211 212 214 215 216 217 218 219 225 226 228 230 231 234 237
  238 242 245 246 275 276 277 278 280 282 283 284 300 390 400 401 402 403 404 405
  406 407 408 409 415 416 420 425 426 427 428 429 430 431 432 440 441 442 443 444
  445 446 450 451 465 466 467 468 469 470 471 472 479 481 482 483 484 485 486 487
  488 489 490 491 492 493 494 495 496 497 498 499 502 503 504 505 506 507 508 509
  510 511 512 513 515 550 551 552 553 554 555 556 557 558 559 560 561 562 563 564
  565 566 567 568 569 582 586 590 601 602 604 605 606 607 608 609 610 612 613 614
  615 617 618 619 620 621 622 623 624 625 626 627 628 629 630 631 632 633 634 646
  647 649 650 651 652 653 654 655 668 669 670 671 672 683 685 686 687 688 689 696
  701 702 703 704 705 706 708 709 710 711 713 714 715 716 717 718 719 720 721 722
  723 724 725 726 727 728 729 730 731 732 733 734 735 736 737 739 740 741 743 744
  745 746 748 749 750 752 753 754 755 756 757 758 759 760 761 762 763 766 767 768
  769 770 771 773 774 775 776 777 778 779 781 782 783 784 785 786 788 789 790 810
  811 812 813 814 815 816 818 820 821 822 823 826 827 828 829 830 833 834 835 836
  837 838 839 840 842 843 844 845 855
`.trim().split(/\s+/))

const serviceCodes: Record<string, string> = {
  '1500': '425', '4000': '100', '6000': '212', '6100': '204',
  '6200': '212', '6300': '212', '6400': '212', '6500': '212',
}

function suggestedCode(row: { code: string; name: string; type: string; subtype: string }) {
  if (row.subtype === 'bank') return row.type === 'asset' ? '400' : '442'
  if (row.subtype === 'receivable') return '401'
  if (row.subtype === 'payable') return '440'
  if (row.subtype === 'tax') return '442'
  if (row.subtype === 'retained') return '467'
  const starter = SERVICE_CHART.find(([code]) => code === row.code)
  return starter && row.name === starter[1] && row.type === starter[2] && row.subtype === starter[3]
    ? serviceCodes[row.code] ?? null : null
}

type Mapping = {
  account_id: string
  tax_code: string | null
  revision: string
  fiscal_start_month: number | null
  account_revision: string | null
}

async function taxYear(db: D1Database, year: number) {
  const entity = await requireEntity(db)
  requireThat(entity.entity_type === 's-corporation', 'Form 1120-S mapping is available for S corporations', 409)
  return { ...yearBounds(year, entity.fiscal_year_start), fiscalStartMonth: entity.fiscal_year_start, entityRevision: entity.revision }
}

export async function taxTrialBalance(db: D1Database, year: number) {
  const { start, end, fiscalStartMonth, entityRevision } = await taxYear(db, year)
  const [balance, saved] = await Promise.all([
    fiscalTrialBalance(db, start, end),
    all<Mapping>(db, 'SELECT * FROM pt_tax_trial_balance_mappings WHERE fiscal_year = ?', year),
  ])
  const mappings = new Map(saved.map(mapping => [mapping.account_id, mapping]))
  const rows = balance.rows.map(row => {
    const mapping = mappings.get(row.id), suggested = suggestedCode(row)
    const needsReview = !!mapping && (mapping.fiscal_start_month !== fiscalStartMonth
      || mapping.account_revision !== row.accountRevision
      || (mapping.tax_code !== null && !ultraTaxCodes.has(mapping.tax_code)))
    return { id: row.id, code: row.code, name: row.name, debit: row.debitBalance, credit: row.creditBalance,
      accountRevision: row.accountRevision, suggestedCode: suggested, taxCode: needsReview ? null : mapping ? mapping.tax_code : suggested,
      previousCode: needsReview ? mapping.tax_code : null, needsReview, revision: mapping?.revision ?? null }
  })
  const revision = await sha256(new TextEncoder().encode(JSON.stringify([year, start, end, entityRevision, balance.priorEarnings, rows])))
  return { year, start, end, entityRevision, revision, basis: balance.basis, debit: balance.debit, credit: balance.credit,
    priorEarnings: balance.priorEarnings, balanced: balance.balanced, rows, unmapped: rows.filter(row => !row.taxCode).length }
}

export const saveTaxTrialBalanceMapping: Command = { need: 'record', async run(c, b) {
  requireThat(c.actor.kind === 'person' && ['owner', 'accountant'].includes(c.actor.role), 'Only the owner or an accountant can change tax mappings', 403)
  const year = Number(b.year), { start, end, fiscalStartMonth, entityRevision } = await taxYear(c.db, year)
  const id = text(b.accountId, 'Account'), row = await account(c.db, id)
  requireThat(b.entityRevision === entityRevision && b.accountRevision === row.revision, 'Fiscal year settings or the account changed; reload and review the mapping', 409)
  requireThat(typeof b.taxCode === 'string', 'Enter a tax code or leave it blank')
  const code = b.taxCode.trim() || null
  requireThat(code === null || ultraTaxCodes.has(code), 'Enter a published UltraTax CS Form 1120-S tax code')
  const current = await one<Mapping>(c.db, 'SELECT * FROM pt_tax_trial_balance_mappings WHERE fiscal_year = ? AND account_id = ?', year, id)
  requireThat((current?.revision ?? null) === b.revision, 'Tax mapping changed; reload', 409)
  const revision = uid()
  const { code: accountCode, name, type, subtype } = row
  const before = current ? current.tax_code : suggestedCode({ code: accountCode, name, type, subtype })
  await run(c.db, [
    authority(c.actor, 'record'),
    guard('(SELECT revision FROM pt_entity WHERE id = 1) = ?', entityRevision),
    guard('(SELECT revision FROM pt_accounts WHERE id = ?) = ?', id, row.revision),
    current
      ? q('UPDATE pt_tax_trial_balance_mappings SET tax_code = ?, revision = ?, fiscal_start_month = ?, account_revision = ? WHERE fiscal_year = ? AND account_id = ? AND revision = ?', code, revision, fiscalStartMonth, row.revision, year, id, current.revision)
      : q('INSERT INTO pt_tax_trial_balance_mappings (fiscal_year, account_id, tax_code, revision, fiscal_start_month, account_revision) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', year, id, code, revision, fiscalStartMonth, row.revision),
    changed(),
    audit(who(c.actor), 'tax-trial-balance.mapping', 'fiscal-year-tax-mapping', `${year}:${id}`,
      { year, start, end, accountId: id, accountRevision: row.revision, revision, before, after: code }),
  ])
  return { taxCode: code, revision }
} }

export async function ultraTaxWorksheet(c: Context, year: number, revision: string | undefined) {
  const report = await taxTrialBalance(c.db, year)
  requireThat(report.unmapped === 0, 'Map every trial balance account before downloading the UltraTax CS worksheet', 409)
  requireThat(report.rows.length && report.balanced, 'The worksheet needs a nonempty, balanced trial balance', 409)
  requireThat(revision === report.revision, 'The tax trial balance changed; refresh the review before downloading', 409)
  const response = xlsxResponse([
    ['Account number', 'Description', 'Unit', 'Tax code', 'Amount'],
    ...report.rows.map(row => [row.code, row.name, '1', row.taxCode, (row.debit - row.credit) / 100]),
  ], `pantry-ultratax-1120s-${year}`)
  await recordReportIssue(c.db, who(c.actor), { kind: 'report', name: `UltraTax CS Form 1120-S · ${year}`,
    from: report.start, to: report.end, basis: report.basis, report: 'trial-balance', revision: report.revision })
  return response
}
