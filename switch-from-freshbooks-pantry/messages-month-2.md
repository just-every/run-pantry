# Sunday 1 November 2026

Maren, everything is loaded into Pantry and agrees with Hollis's figures, but it doesn't count until you approve it. Until then Pantry shows nought for every balance.

**Please press one button**
1. Open http://127.0.0.1:8920/app/move-in on the office computer. If it asks you to sign in, ask your friend for the link.
2. In the top box, "Waiting for sign-off", press **Accountant sign-off**. As the owner, you may.
3. Don't press the red "Undo import" beside it, and ignore the upload forms below.

It can't be undone afterwards, so look at the figures and the two questions below first.

**How we stand, evening of 31 October**

**Money in the bank: £8,215.40.** The bank says £8,405.40, but your £190.00 membership had not gone through yet.

**Owed to us: £6,522.00**

| Customer | Invoice | Owed | In pounds | Due |
|---|---|---|---|---|
| Quill & Stone | 0000398 | rest of £600 | £360.00 | 13 Sept, **late** |
| Kessler | 0000407 | €400, rest of €1,000 | £344.00 | 18 Oct, **late** |
| Kessler | 0000409 | €2,300 | £1,978.00 | 4 Nov |
| Brightwell | 0000412 | £1,440 | £1,440.00 | 11 Nov |
| Orchard | 0000415 | $3,200 | £2,400.00 | 25 Nov |

**Held for work not yet done: £774.00.** This is Ateliers Morvan's €900.

**We owe: £949.00**

| Who | Owed | In pounds | Due |
|---|---|---|---|
| LexTools | $120 | £90.00 | 12 Nov |
| Ines Duarte | €650 | £559.00 | 20 Nov |
| Hollis | £300 | £300.00 | 29 Nov |

The VAT owed is £512.40 on top of that.

**What came along**
- All the balances, the five invoices, the three bills and Morvan's money.
- Nine customers and three suppliers.
- Reminders are off for Quill & Stone.

**What did not come along**
- **Work not billed yet:**
  - Orchard: 6.5 hours, $390.
  - Brightwell: 4 hours, £180 plus £36 VAT.
- **Juno's draft invoice, £350.** It has no VAT on it, though UK customers pay 20%. Is the £350 before VAT, and is the work finished?
- **Customers' addresses, tax numbers and notes.** I have listed them, but they must be typed in.
- **Old paid invoices, payments and all PDFs.**
- **Left out on purpose:** the old "Kessler Verlag" customer, and the deleted invoice 0000402.

**Two questions only you can answer**
1. Tidewater paid £260 on 29 October. FreshBooks has no invoice or payment for it. What was it for?
2. FreshBooks says Morvan paid €2,730 (invoice 0000413) on 17 October. The October bank statement doesn't show it. Did it arrive? If not, they still owe it, and Hollis must know before you press the button.

**In FreshBooks**
- Enter nothing new there.
- Turn off any reminders and repeating invoices.
- Save the invoices, bills and receipts as PDFs before the end of December. Our bills folder is empty.

**Please tell Hollis** that Pantry shows Morvan's £774 as a credit under customers, not on its own line. So "Trade debtors" reads £5,748.00 instead of £6,522.00.

Tell me when you have pressed the button. I will then check the balances and set up VAT, once Hollis confirms how sales abroad should be marked.

---

## For the friend who installed it

I got as far as "waiting-for-sign-off" with all six checks matching and nothing refused. I read the page wording in the source and did not open the pages.

**Done by hand**
- **No FreshBooks import.** The guide says "Zoho Books and FreshBooks have no kit of their own yet". I wrote six tables with a script, `/root/larkfield-second/work/make-tables.py`.
- **Part-paid invoices.** The guide says Invoice Details shows "not how much is left of one paid in part" and points to Accounts Aging, which we didn't have. I took the open amounts from the nephew's API files.
- **Customer details.** The customer table has only `externalId, name, email, termsDays`, and `pantry.contact.record` has no address either. Addresses, contacts, tax numbers and notes must be typed in. They are in `/root/larkfield-second/work/customer-details-to-type-in.csv`.
- **Slow steps.** `pantry.move_in.continue` brings in "ten from tables" per call, so 56 records took six calls.

**Misleading or awkward**
- **Deposits.** The guide says "Pantry keeps it with the receivables… take it out of that row of the trial balance". The opening balances therefore no longer match the accountant's line by line: totals are £35,488.05 against £36,262.05. The guide also says "a moved credit cannot be refunded there".
- **Bank name is compulsory.** `institution` is required and our papers don't name the bank. I entered "Larkfield Business Current". I found no way to change it later.
- **Original foreign amount is lost.** The table takes `foreignOpen` but no foreign original. `pantry.currency.inspect` now gives invoice 0000407 a `foreignTotal` of €400, when it was €1,000.
- **Reports before sign-off.** `pantry.receivables.aging` answers `"openTotal": 0`, `"agrees": false`, `"postingCount": 5`, without saying that sign-off is pending. `pantry.currency.inspect` already lists the open foreign items.
- **What was left out.** The program gives one general line, "Whatever these tables do not hold", with count 0. The real list had to come from the old records.
- **The two guides disagree.** `MOVE-IN.md` says "Open amounts must be positive" and omits the currency columns. `docs/move-in.md` allows amounts below zero and lists those columns.
- **Sign-off page.**
  - The tool says the owner "compares the trial balance and signs off at /app/move-in", but the page shows only counts, not the balances.
  - "Accountant sign-off" is a confusing button name for an owner.
  - The menu says "Move in from QuickBooks or Xero", which doesn't suggest FreshBooks.
- **Missing papers.** "9 open invoices and bills have no source document in these spreadsheets. Upload their originals in Documents."

**Left for later on purpose**
- **VAT codes.** They would attach to the imported VAT account, and the guide says "dependent records can refuse undo". I will add them after sign-off.

**Also seen**
- During one command the computer's proxy reported a refused connection to `workers.cloudflare.com:443`. Nothing failed, and I don't know what made it.

The diary is `/root/larkfield-second/work/diary.md`, and the unbilled work is in `/root/larkfield-second/work/still-to-bill.csv`.

# Friday 20 November 2026

Maren, everything is entered and agrees with the bank to the penny. **The three invoices are made but not sent.** Sending them waits for your yes.

## What I need from you

**1. Look at the invoices first.** I can't see the finished page from here, and it can't be changed once it's made.
- Open http://127.0.0.1:8920/app/sales and choose **Invoice templates**.
- Under "Preview with a real invoice", pick INV-0416, then INV-0417 and INV-0418.
- Check that each shows our VAT number, our address and the customer's address. Our VAT number is in none of my papers, and I never typed in the customers' addresses.
- Orchard also like their order number on invoices. I have none for this job, so INV-0418 has none.

**If anything is missing, don't approve that invoice.** Tell me what is missing, and our VAT number, and I'll tell you how we put it right.

**2. If they look right, press "Approve" on each page:**
- [Brightwell, INV-0416]([link])
- [Ateliers Morvan, INV-0417]([link])
- [Orchard, INV-0418]([link])

These requests run out just after 5 o'clock today. If you miss them, tell me and I'll ask again. Tell me when you have pressed, and I'll check that they went.

## How we stand this evening

**Money in the bank: £11,716.51**, the same as the bank says.

**Owed to us: £3,788.28**

| Customer | Invoice | Owed | In pounds | Due |
|---|---|---|---|---|
| Quill & Stone | 0000398 | £360 | £360.00 | 13 Sept, **late** |
| Orchard | 0000415 | $3,200 | £2,400.00 | 25 Nov |
| Brightwell | INV-0416 | £180 + £36 VAT | £216.00 | 6 Dec |
| Ateliers Morvan | INV-0417 | €600, after their €900 | £519.00 | 10 Dec |
| Orchard | INV-0418 | $390 | £293.28 | 12 Dec |

Priya gets no reminders, so that one is yours to ring about. Kessler have paid everything.

**Held for work not yet done: £430.00.** This is Norrland's €500. Morvan's €900 is now used up.

**We owe: £713.28**
- Hollis: £300.00, due 29 November.
- Ines: €480, £413.28, due 13 December. This is her new bill. Her older one is paid, and so is LexTools.

VAT owed is £548.40 on top: £512.40 from before, plus £36 from Brightwell. The VAT on Ines's new bill (£82.66) is added and taken off again, as Hollis said.

## Why the pounds are not the pounds we wrote

We write down pounds at Hollis's rate. The bank changes the money at its own rate on the day, and often keeps a fee.

| | We wrote | Bank moved | Rate | Fee |
|---|---|---|---|---|
| Kessler €2,300 in | £1,978.00 | £1,960.50 | £11.50 | £6.00 |
| Kessler €400 in | £344.00 | £343.20 | £0.80 | none |
| Norrland €500 in | £430.00 | £424.00 | none | £6.00 |
| LexTools $120 out | £90.00 | £93.64 | £1.80 | £1.84 |
| Ines €650 out | £559.00 | £564.95 | £1.95 | £4.00 |

Rates cost us £16.05 and these fees £17.84. The bank also took its £8.00 account fee. Brightwell's £1,440 came in exactly.

**After 30 November** I need the bank's last list for the month and Hollis's rates for that day. Please also delete Juno's draft in FreshBooks.

---

## For the friend who installed it

All eight bank lines are matched and the three statements are reconciled. I read the page wording in the source, not on screen.

**Stopped me**
- **Sending needs the owner.** `pantry.invoice.send` answered `approval_required`: "The person the agent works for must approve Email an issued invoice to its customer". The requests expire at 17:02 and 17:03, which is short for someone away from the computer. I don't yet know whether mail works on this installation.
- **I can't see the invoice document.** The guide says "Add your business's own tax number… to the invoice template", but no tool shows the template or the PDF. `pantry.invoice.issue` gives no warning if they are empty, and the PDF is fixed at issue.
- **INV-0417 can't simply be voided.** Its credit is applied, and "An application cannot be taken back". Voiding needs you to "Undo payments and credit applications" first.

**Misled me**
- **Automatic matching.** The guide says a deposit for exactly an open invoice's amount that names the invoice number "is recorded as the customer's payment". Brightwell's £1,440 line named `0000412`, but Pantry said "No recorded money names this line. What is it?" I recorded it by hand.
- **Wrong date.** I gave the membership payment as 30 October. Pantry says "The books already hold it, dated 2026-11-01".

**By hand or awkward**
- **Two lines matched one by one.** For the membership and Norrland's deposit, Pantry said "Only the match is missing" but did not match them.
- **No VAT choice for "outside the UK".** The treatments are standard, reduced, zero, exempt or reverse-charge. I used one reverse-charge code for all sales abroad, including Orchard in the US. Hollis should know this.
- **Morvan's remaining €600 shows as £519.00.** At the invoice's own rate it is £517.20. The €900 came in at a different rate, and the £1.80 stays in the invoice until it is paid.
- **No order number field.** `pantry.invoice.issue` offers only a free-text memo.

The diary is `/root/larkfield-second/work/diary.md`. Every call and answer is in `/root/larkfield-second/work/nov/`.

# Friday 20 November 2026, later

Maren, the three new invoices are made, with the customers' addresses on record so they print. Nothing has been sent; that waits for your yes.

## Please do this now

**1. Look at them first.** I still can't see the finished page from here.
- Open http://127.0.0.1:8920/app/sales and choose **Invoice templates**.
- Leave "Saved invoice template" as it is.
- Under "Preview with a real invoice", pick INV-0419, then INV-0420 and INV-0421.
- Check that each shows our address, our VAT number, how to pay and the customer's address.

**2. If they are right, press "Approve" on each page:**

| Customer | Invoice | Amount | Dated | Due | Your yes |
|---|---|---|---|---|---|
| Brightwell | INV-0419 | £180 + £36 VAT = £216 | 6 Nov | 6 Dec | [Approve page]([link]) |
| Ateliers Morvan | INV-0420 | €1,500, of which €600 is left to pay | 10 Nov | 10 Dec | [Approve page]([link]) |
| Orchard | INV-0421 | $390, with PO-5521 on it | 12 Nov | 12 Dec | [Approve page]([link]) |

**The pages stop working at about eight minutes past five.** If you miss them, tell me and I'll ask again. If something looks wrong, don't press; tell me what you see.

**On Morvan's invoice,** the "Amount due" line will still say €1,500. The note below it says €900 was paid on 20 October and €600 remains. Pantry can't take the €900 off that line. If you don't want it to go out like that, don't press that one.

Tell me when you have pressed, and I'll check that they went.

## What happened to the old ones

- **INV-0416 (Brightwell) and INV-0418 (Orchard)** are cancelled. They stay in the books marked as cancelled, and their numbers won't be used again.
- **INV-0417 (Morvan)** couldn't simply be cancelled, because their €900 was already set against it. I cancelled it with a credit note, CR-0013, for the full €1,500. The €900 is now on the new invoice. Morvan don't need to see the credit note.
- **The three old approval pages** no longer work. You can ignore them.

**How we stand hasn't changed:** £11,716.51 in the bank, £3,788.28 owed to us, £430.00 held for Norrland and £713.28 that we owe. VAT owed is still £548.40.

I also put in the addresses for Kessler, Quill & Stone, Müller and Norrland, so their next invoices will be right. Tidewater and Juno have no full address in our papers, so please send me theirs before we bill them.

---

## For the friend who installed it

**Better in this version:** `pantry.contact.record` now takes an address, so I could put these in myself.

**Still in the way**
- **I can't check the finished invoice.** No tool, and no `pantry://invoice/…` answer, shows the document, the template or whether an address and VAT number are on it. `pantry.invoice.issue` doesn't warn when they are missing. That is how three unusable invoices were made this afternoon.
- **A set-off can't be undone.** `pantry.invoice.void` is "Refused once money or a credit is applied: credit and refund that invoice instead", and `pantry.credit.apply` says "An application cannot be taken back". For INV-0417 I had to:
  1. credit the whole invoice with `pantry.credit.issue`
  2. issue a new one
  3. apply the freed €900 again

  The figures came out exact, but the guide doesn't describe this route for money paid ahead, where there is nothing to refund.
- **Money paid ahead doesn't show in the invoice total.** The invoice is fixed when it is issued, before a credit can be applied. "Amount due" therefore stays at the full €1,500, and only my note says €600.
- **No order number field.** `pantry.invoice.issue` still has only the memo and the line text, so PO-5521 is in both.
- **Short approval time.** The new requests also run out after about half an hour ("before 2026-11-20T17:08:42").
- **Vague refusals.** The old send requests answer "The operation conflicts with the current books." The useful part is only in `next`: "Do not send it. Send the invoice that replaced it, if there is one."

Whether mail really leaves this computer is still untested, because nothing has been approved yet.

The diary is `/root/larkfield-second/work/diary.md`. The calls and answers are in `/root/larkfield-second/work/nov/`.

# Monday 30 November 2026

Good evening Maren. November is finished and locked.

**How the business stands on 30 November**
- **In the bank:** £13,355.51, the same as the bank's own figure.
- **After settling up:** about £12,618, once customers have paid you, you have paid what you owe, and Norrland's deposit is set aside. Company tax is not in that figure; Hollis works it out at year end.

**Did we make money this month?** Yes, a little: **£116.31 after your £1,200 salary.**
- You billed £1,766.28 before VAT. Ines cost £413.28 and the bank £43.84, and exchange rates gave you £7.15.
- About £473 of that billing was for hours you worked in late October.
- I have no note of hours you worked in November and have not billed. If there are any, tell me.
- Since April the profit is £11,481.66.

**Who still owes us: £656.40**
- **Quill & Stone:** £360.00, due since 13 September. Priya gets no reminders, so that call is yours.
- **Orchard:** $390, about £296.40, due 12 December.

**Whom we owe**
- **Ines:** €480, about £415.20, **by 13 December**. You pay this at the bank.
- **VAT:** £548.40 so far. Our papers do not give the date; ask Hollis.
- **Norrland:** nothing to pay, but £430.00 of the bank money is theirs until you do the work.

**Why the pounds that arrived are not the pounds we billed**
The exchange rate moves between the bill and the payment, and the bank usually keeps a fee.

| Payment | In our books | Arrived | Rate | Bank fee |
|---|---|---|---|---|
| Kessler €2,300 | £1,978.00 | £1,960.50 | −£11.50 | −£6.00 |
| Kessler €400 | £344.00 | £343.20 | −£0.80 | none |
| Orchard $3,200 | £2,400.00 | £2,413.60 | +£25.60 | −£12.00 |
| Morvan €600 | £519.00 | £509.40 | −£3.60 | −£6.00 |

**For your partner: if we had to go back, what would we lose?**
- **No money and no customers.** Everything since 1 November can be typed into FreshBooks again. Today that is 18 short entries, and it grows every week.
- **What we would lose:** the November lock, the link between each bank line and the books, and the record of who did what. That record can be saved to read, but not carried over. Hollis would work out the pounds and the VAT on foreign bills by hand again.
- **No button does it.** Pantry can only prepare its books for QuickBooks or Xero, and only for a finished year. Ours ends on 31 March.
- **What we would have to do:**
  1. Save the accounts and invoices out of Pantry.
  2. Keep paying for FreshBooks after December.
  3. Type in the 18 entries, without sending the invoices again.
  4. Check the totals.
  5. Give Hollis the November file.

The full steps and the 18 entries are written down in the two files at the end of your part.

**Only you can do these**
1. **Hollis's file:** open http://127.0.0.1:8920/app/close and choose November 2026. You will see that it is locked. Press **Download the accountant package for November 2026** and send the file to Hollis.
2. **FreshBooks, before the end of December:** save your old invoices as PDFs, plus the receipts and old bills. They did not come along.
3. **FreshBooks reminders:** check that automatic ones are off. It still thinks four paid invoices are unpaid: 0000407, 0000409, 0000412 and 0000415.
4. **A safety copy:** ask your friend for a full copy of the books, kept away from this computer. I cannot make one.

**Two things to know**
- **Your salary:** Pantry wanted your own word on what the £1,200 was. I used your message and the bank's words "SALARY NOVEMBER", and noted that I had not asked you separately. If that is wrong, tell me.
- **October is not locked,** because you asked for November. Something dated 31 October could still change the starting balances. Say so if you want it locked too. If November ever has to change, only you can reopen it, on the same Close page.

Files are in /root/larkfield-second/work/going-back:
- going-back.md
- to-type-into-freshbooks.csv

---

## For the friend who installed it

**Stopped me or needed handwork**
- **Morvan's €600 was not matched to its bank line.** The words were "A payment of this amount is recorded, but the line does not name it. Is it the same money?" Customer, day, euros and pounds were all the same. Orchard's payment, written the same way, matched by itself.
- **The salary was refused.** The words were "It may pay a tax, wages or a loan the books already owe. Ask the owner what it settled.", then "Nothing was booked. 1 line may not be a new cost." The books owe no wages or loan. I was given no page where Maren could answer; I had to type the answer in `ownerSays`, and the program cannot tell who said it.

**Misleading**
- **Locking and month-end revaluation asked nobody.** The revaluation's description says "It cannot be taken back", yet both went through with no approval page. Decide whether you want Maren asked.
- **November locked while October is open, without a warning.** For October it also says "revalue each currency", although the opening already uses Hollis's 31 October rates. I left that alone.
- **A refusal that does not mention the lock.** After locking, I tried to reopen a checklist task and got "The operation conflicts with the current books." and "Read the latest balances and reconciliation evidence before proceeding." A new entry got the clear answer: "The accounting period is locked."
- **Cancelled invoices look live.** `pantry.investigation.inspect` lists INV-0416, 0417 and 0418 at full amount with `"sent": false`, and nothing says they were voided or credited.
- **A finished bank statement still reads `"ready": false, "blockers": []`.**
- **The lock answers only `{"id": "2026-11"}`.** I had to look it up again to see that it had worked.

**Missing**
- **No way back to FreshBooks.** The guide offers only "QuickBooks Online or Xero and a closed fiscal year". The program text also wants every month since the books began locked, so October would stop it.
- **No download of all invoice PDFs or attached papers.** The accountant package only lists papers: "open them in Pantry". I have no tool to fetch the package or see an invoice PDF.
- **Button names:** some are not in the guides, so I took them from the program text in `run-pantry`. I have not seen the pages themselves.
- **Backup needs you.** It takes `rer dev --stop`, then `rer export --output exports/pantry-books.rer`. I do not know whether a copy has ever been made. Please make one and store it elsewhere.

**Also seen:** "workers.cloudflare.com:443 — connect_rejected, HTTP 403" while Pantry commands ran. Nothing failed, and I do not know the cause.
