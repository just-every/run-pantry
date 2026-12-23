# Messages to Maren

Word for word, in order. One approval link is replaced by [link]. No separate part was ever written for the friend who installed Pantry.

---

# Message 1: Sunday 1 November 2026

Maren, Pantry is installed on this computer and its books are empty. I did a trial move in a separate practice copy, and the totals matched Hollis's figures for 31 October to the penny. **But Pantry can't make invoices in euros or dollars, and five of your nine customers pay that way.**

## What will change
- **Invoices abroad:** you'd write euro and dollar invoices elsewhere, and I'd enter them in Pantry in pounds. FreshBooks can do this until the end of December. After that you'd need another way; I could prepare the invoices as documents for you to send.
- **Email:** Pantry on this computer sends none, so you'd send invoices and chase late payers yourself. Priya will get no reminders. I'll also switch hers off in Pantry.
- **Bank:** you download the statement and I load it. When a customer pays in euros or dollars, I enter the bank's fee and the exchange difference by hand.
- **VAT:** Pantry adds it up but doesn't send returns to HMRC.
- **One computer:** Hollis can't sign in from their office. The books need regular backup copies kept elsewhere.

## What comes over
- Nine customers, three suppliers and Hollis's balances.
- Five unpaid invoices (£6,522.00) and three unpaid bills (£949.00).
- The £190.00 membership the bank hadn't taken yet.
- Morvan's €900, as £774.00 held for them. I'd set it against their job by hand, in a way Hollis agrees.

## What won't come over
- 71 paid invoices, two paid bills, past payments and copies of documents. Save the invoice copies from FreshBooks before it ends.
- The old "Kessler Verlag" customer and its deleted €1,000 invoice.
- Addresses, notes and Juno's draft invoice. I'll retype these.
- Unbilled hours: Orchard 6.5 hours ($390) and Brightwell 4 hours (£180 plus VAT). I'll keep these on a list for billing.

## What it will cost
- **Pantry:** free on this computer.
- **FreshBooks:** nothing extra until the end of December. Cancel it before it renews, but not until Hollis has accepted November in Pantry.
- **Hollis:** ask if they'd charge for checking the move.
- **Putting Pantry online later:** this would let it send email and let Hollis sign in, but still not make euro or dollar invoices. It needs outside accounts. I couldn't find prices, as Pantry's website is blocked here.

## What I need from you
1. **Do you want to go ahead,** knowing about the euro and dollar invoices? I'd say yes only if you're happy to write those elsewhere.
2. **Did Morvan's €2,730 arrive (invoice 413)?** FreshBooks says it was paid on 17 October, but it isn't on the October bank statement.
3. **What was Tidewater's £260 on 29 October for?** FreshBooks has no invoice or payment to match it.
4. **Should Juno's £350 draft have VAT added,** making it £420? It has none now.
5. **Who sends your VAT returns, and does that depend on FreshBooks?** Please ask Hollis.
6. **Can someone correct this computer's date?** It says 23 December, so Pantry would show invoices as late when they aren't.

If 2 or 3 changes Hollis's figures, I'll need a corrected sheet first. After your yes, I'll load everything and show you. It can be undone until you or Hollis sign it off; after that, mistakes can only be fixed with correcting entries.

---

# Message 2: Sunday 1 November 2026

Maren, the new books are set up in the office Pantry, but the balances and unpaid invoices are not in yet. My command can only bring those in from QuickBooks or Xero, so you need to upload three files. Nothing has been sent, booked or signed, and my own copy is stopped.

**In the office copy now**
- Your company details: pounds, year from 1 April, books from 1 November
- 18 accounts, all still at zero
- 9 customers and 3 suppliers, with names, emails and payment days only
- UK VAT at 20%, and a no-VAT choice for customers abroad
- Reminders to Quill & Stone switched off for good

**What you must do now**
1. Open http://127.0.0.1:8910/app/move-in and choose **Spreadsheet**.
2. Set **Spreadsheet cutover date** to 31 October 2026.
3. Add these files from the folder `/root/larkfield/upload/`:
   - **Open invoices**: `1-open-invoices.csv`
   - **Open bills**: `2-open-bills.csv`
   - **Opening trial balance**: `3-opening-balances.csv`
4. Under **Bank balances**, fill in:
   - Account name: `Current account 3302`
   - Bank: `Larkfield Business Current`
   - Last four digits: `3302`
   - Reconciled statement balance: `8405.40`
5. Press **Preview spreadsheets**. It must say **All match** and **Refused spreadsheet rows (0)**. If not, stop and tell me.
6. Press **Import spreadsheet records as staged**. It will say 0 accounts and 0 customers came in, which is right because I had already added them.
7. **Do not press Accountant sign-off yet.** Write to me, and I will check the result against Hollis's sheet. Then Hollis looks, and one of you signs. It can be undone until then, but not after.

I practised these exact clicks in a throwaway test, and everything matched.

**Compared with Hollis**

These are the figures in the files:

| | Hollis | Pantry |
|---|---|---|
| Customers owe you | 6,522.00 | 6,522.00 |
| You owe suppliers | 949.00 | 949.00 |
| Bank | 8,215.40 | 8,405.40 |
| Card payments not yet at the bank | no such line | 190.00 owed |
| Total each side | 36,262.05 | 36,452.05 |

All the other lines are the same. The only difference is your 190.00 membership: the page has no box for it, so I gave it its own line. 8,405.40 less 190.00 is Hollis's 8,215.40. Please show Hollis this.

**Invoices for customers abroad**

Pantry prints and emails invoices in pounds only. So for each one:
1. You tell me the job, and I book it in Pantry, which gives the invoice number.
2. I make a PDF in euros or dollars.
3. You email it. Pantry will not remind these customers, so you chase them yourself.

Please look at the two samples in `/root/larkfield/invoices/`, and don't send either:
- `example-kessler-euros.pdf` is made up.
- `draft-orchard-dollars.pdf` is your 6.5 unbilled October hours, 390 dollars.

**What is not as it was**
- Old paid invoices and bills stay in FreshBooks. Save what you want to keep before December ends.
- Unpaid euro and dollar invoices and bills are held in pounds at Hollis's 31 October rates. When they are paid, any difference goes to "Exchange differences".
- Morvan's 900 euros come in as a balance of 774.00. Pantry cannot take it off an invoice by itself, so Hollis should agree how we book it.
- New invoice numbers start at INV-0001. To carry on from your old ones, open http://127.0.0.1:8910/app/sales?tab=templates, set **Next invoice sequence number** to 416 and save.
- Customer addresses are not in Pantry. The PDFs for customers abroad already have them. I'll send you the UK ones to type in later.

**Please send me**
1. Your company address, VAT number and how customers should pay you. An old FreshBooks invoice may show all three.
2. The VAT numbers of Müller and Norrland, and Orchard's PO number.
3. From Hollis: which exchange rate list to use for invoice dates, and whether Orchard, in the US, needs a different VAT choice from your EU customers.
4. Shall I bill Orchard's 390 dollars, and Brightwell's 4 hours (180.00 plus 36.00 VAT, so 216.00 pounds), once the books are signed?

Please also ask your friend to make a backup of the office Pantry after sign-off and keep it on another computer. I can't do that with my command.

The diary is up to date in `/root/larkfield/work/diary.md`.

---

# Message 3: Sunday 1 November 2026

**Yes, it is right: you can press Accountant sign-off at http://127.0.0.1:8910/app/move-in.**

**What I checked**
- 16 of Hollis's 17 lines are the same to the penny. The other is the bank: 8,405.40 less the 190.00 on its own line is Hollis's 8,215.40.
- The five unpaid invoices have the right numbers, dates and amounts, 6,522.00 in all. The three unpaid bills come to 949.00, which is right. I can't open the bills one by one with my command.
- Reminders to Quill & Stone are off.

**What cannot be undone after you press it**
- **Undo import** stops working, so the upload cannot be taken back or done again.
- The opening balances of 31 October are fixed. A mistake found later is put right with a new correcting entry that stays visible.
- The books stay in pounds for good.

**After you have pressed it**
1. Tell me, and I will check the figures once more.
2. Ask your friend to make a backup and keep it on another computer.
3. **Don't email the five old invoices from Pantry.** Your customers already have them, and Kessler and Orchard would get theirs in pounds. Pantry sends no reminders for these five, so you chase late payers yourself.

**For Hollis:** when the November bank statement shows the 190.00, send it to me. I will book it, and that line goes to zero.

**Your answers**
- Your address, VAT number, "bank transfer to our account ending 3302" and PO-5521 are now on the PDFs. The Orchard draft is dated 12 November and lacks only its number from Pantry: `/root/larkfield/invoices/draft-orchard-dollars.pdf`. Please don't send it yet.
- Orchard keeps the same no-VAT choice.
- I will bill nothing until you tell me: Brightwell on 6 November, Orchard on 12 November.
- Before 12 November, please ask Hollis which dollar rate to use for Orchard's invoice. I only have their 31 October one, 0.7500.
- I need Müller's and Norrland's VAT numbers before their first invoices. Norrland's job starts this month, so ask them first.

I understand about the euro invoices. We go on with the PDFs for now.

---

# Message 4: Friday 6 November 2026

Maren, the bank list is in and Pantry agrees with the bank to the penny: **10,082.26 pounds**. Brightwell's invoice is made but not sent yet, because the email needs your yes.

**Press this before 5:02 pm today**
1. Open [link]
2. Press **Approve**. That sends invoice INV-0416 to Brightwell: 180.00 plus 36.00 VAT, 216.00 in all, due 6 December.
3. Tell me, and I will check that it went. If the time runs out, I will ask again.

To see the invoice first, open http://127.0.0.1:8910/app/sales?tab=invoices.

The email also has a "View the invoice and pay" link that opens only on your office machine. The PDF should be attached, but I can't confirm that from here. Please ask Brightwell whether they got it.

**Why the bank amounts differ**

| | Kessler, 2,300 euros | LexTools, 120 dollars |
|---|---|---|
| In our books, at Hollis's rate | 1,978.00 | 90.00 |
| At the bank's own rate | 1,966.50 | 91.80 |
| Bank's fee | 6.00 | 1.84 |
| Came in / went out | 1,960.50 in | 93.64 out |

- **Kessler:** you got 17.50 less than our books expected: 11.50 from the rate and 6.00 in fees.
- **LexTools:** you paid 3.64 more: 1.80 from the rate and 1.84 in fees.

Both are fully paid, and nobody owes anything more on them. The 190.00 is booked too, so its line is now zero, as Hollis wanted.

**Who owes you: 4,760.00**

| Customer | Pounds | Due |
|---|---|---|
| Quill & Stone | 360.00 | 13 September, 54 days late |
| Kessler, the older invoice (400 euros) | 344.00 | 18 October, 19 days late |
| Brightwell, October invoice | 1,440.00 | 11 November |
| Orchard (3,200 dollars) | 2,400.00 | 25 November |
| Brightwell, today's invoice | 216.00 | 6 December |

**Whom you owe: 859.00**
- Ines Duarte: 559.00 (650 euros), due 20 November
- Hollis: 300.00, due 29 November

The books also show 548.40 of VAT owed. You still hold Morvan's 900 euros (774.00) for the job you start this month.

**What you should do**
1. Ask Kessler about the 400 euros still open on invoice 0000407. Pantry won't remind them.
2. Ring Priya about the 360.00, if you want to. Pantry will not remind them.
3. Pay Ines by 20 November and Hollis by 29 November.
4. Put your address on future Pantry invoices. I should have told you this last time. Open http://127.0.0.1:8910/app/sales?tab=templates, press **Edit invoice template**, and put your address and VAT number in **Business address on invoices**. Then save. For today's invoice I wrote them in the note at the bottom.
5. Before 12 November, get the dollar rate for Orchard's invoice from Hollis. I also still need Müller's and Norrland's VAT numbers before their first invoices.
6. Ask your friend whether the link in Pantry's emails can be made to work outside the office. Once today's invoice is sent, Pantry will by default also email Brightwell reminders around 6 December, with the same link.

Please start the next bank list on 7 November. If the bank still adds something dated today, tell me. Pantry could not read the "brought forward" and "closing balance" rows, so I used a copy without them. Your own file is unchanged.

---

# Message 5: Friday 13 November 2026

Everything from this week is in the books, and the bank list agrees to the penny: Brightwell's 1,440.00 for invoice 0000412 came in on 11 November.

**The two PDFs for you to email**
- **Morvan:** `/root/larkfield/invoices/INV-0417 Ateliers Morvan.pdf`. It shows 1,500 euros, less 900 paid ahead on 20 October, **left to pay 600 euros** by 10 December. I described the work as "Catalogue translation, French to English", taken from Ines's bill. Tell me if that is wrong.
- **Orchard:** `/root/larkfield/invoices/INV-0418 Orchard Health.pdf`. It shows 390 dollars, to be paid by 12 December, with their number PO-5521.

Pantry sends no reminders for these two, so if they are late you would have to chase them yourself.

**How we stand on 13 November (in pounds)**

In the bank: **11,522.26**

| Owed to us | Pounds | Due |
|---|---|---|
| Quill & Stone 0000398 | 360.00 | 13 September, **late** |
| Kessler 0000407 (400 euros) | 344.00 | 18 October, **late** |
| Orchard 0000415 (3,200 dollars) | 2,400.00 | 25 November |
| Brightwell INV-0416 | 216.00 | 6 December |
| Morvan INV-0417 (600 euros) | 517.20 | 10 December |
| Orchard INV-0418 (390 dollars) | 293.28 | 12 December |
| **Total** | **4,130.48** | |

| We owe | Pounds | Due |
|---|---|---|
| Ines ID-2026-31 (650 euros) | 559.00 | **20 November** |
| Hollis 7714 | 300.00 | 29 November |
| Ines ID-2026-34 (480 euros, new) | 413.28 | 13 December |
| **Total** | **1,272.28** | |

The books also show 548.40 of VAT owed. Hollis decides what is paid and when. Euro and dollar amounts will come out slightly different in pounds on the day they are paid.

**What to do**
1. Email the two PDFs.
2. Pay Ines's older bill, 650 euros, by next Friday, 20 November. Pay Hollis's 300.00 by 29 November.
3. Ask Kessler about the 400 euros, now almost four weeks late.
4. Have a word with Priya about the 360.00, if you wish. Pantry will not remind them.
5. Get Norrland's VAT number before you bill them, and Müller's too.
6. Send Hollis this note:

> "Morvan's 900 euros paid ahead (774.00 pounds) are now set against INV-0417. Pantry has no direct way for my helper to do this, so the bank account in the books shows 774.00 in and 774.00 out on 10 November. The bank never had those two entries. They cancel out, the bank balance is right, and 1.80 went to exchange differences. Is that fine? It can still be changed. Ines's new bill, ID-2026-34, is booked as reverse charge, as printed on it: 82.66 VAT on both sides, nothing to pay. Is that right? Please also send the rates for 30 November, and say whether you want the open euro and dollar amounts brought to those rates."

I had told you Hollis should agree how Morvan's 900 euros are booked. I went ahead so you could send the invoice today. Whatever they answer, Morvan's invoice stays the same.

The diary is up to date.

---

# Message 6: Friday 20 November 2026

All four lines on this week's bank list are in the books, and they agree with the bank to the penny.

- **Norrland:** their 500 euros came to 430.00 pounds, less a 6.00 bank fee. The 430.00 is held as money paid ahead, not counted as a sale.
- **Kessler:** the old 400 euros are fully paid. They owe us nothing now.
- **Ines:** the 650 euros are paid. The bank took 564.95, including a 4.00 fee.
- **Account fee:** 8.00.

**How we stand on 20 November (in pounds)**

In the bank: **11,716.51**. Of this, 430.00 is Norrland's until you do the job.

| Owed to us | Pounds | Due |
|---|---|---|
| Quill & Stone 0000398 | 360.00 | 13 September, **late** |
| Orchard 0000415 (3,200 dollars) | 2,400.00 | 25 November |
| Brightwell INV-0416 | 216.00 | 6 December |
| Morvan INV-0417 (600 euros) | 517.20 | 10 December |
| Orchard INV-0418 (390 dollars) | 293.28 | 12 December |
| **Total** | **3,786.48** | |

| We owe | Pounds | Due |
|---|---|---|
| Hollis 7714 | 300.00 | 29 November |
| Ines ID-2026-34 (480 euros) | 413.28 | 13 December |
| **Total** | **713.28** | |

The books also show 548.40 of VAT owed, unchanged.

**What to do**
1. Pay Hollis's 300.00 by Sunday 29 November.
2. Watch for Orchard's 3,200 dollars, due Wednesday. Pantry does not remind them.
3. Ask Norrland for their VAT number now, since they have already paid.
4. Speak to Priya about the 360.00, if you wish.
5. Send Hollis this note:

> "Norrland Film in Sweden paid 500 euros ahead on 17 November for a job in December. We have no VAT number for them yet. Does this money count for VAT in November, and should they get a paper for it now? We hold it at 430.00 pounds and would leave it there at month end. Is that right?
>
> Orchard's older invoice 0000415, 3,200 dollars, came over from FreshBooks in pounds only, so Pantry cannot bring it to the 30 November rate. If it is still unpaid that day, what do you want done?"

**For the month end, I need two things from you:**
- the bank's list up to and including **Monday 30 November**
- Hollis's rates for that day

I will then do these in order:
1. **Put in the last bank list.**
2. **Put Morvan's two 774.00 entries right with the bank**, as Hollis asked. This is not done yet. The reason for them is written on the entry that takes the 774.00 out, where Hollis can read it.
3. **Bring the open euro and dollar amounts to Hollis's rates.** This cannot be undone, so the bank list and the rates must be final first.

I tried these steps on a practice copy and they worked. The diary is up to date.

---

# Message 7: Monday 30 November 2026

**November is finished and closed.** The books and the bank agree at 13,355.51, and every line on the bank's lists has been matched. There is no button for you to press.

- **Morvan:** they have paid in full. The two 774.00 entries are now matched with Morvan's own payment of 26 November, as Hollis asked.
- **Open euro and dollar amounts:** they are now at Hollis's rates for 30 November.
- **Norrland:** their money stays at 430.00.
- **Closed month:** Pantry now refuses anything dated in November.

**Did you make money? Yes, a little: 116.31 pounds, after your salary**

| November | Pounds |
|---|---|
| Sales: Morvan 1,293.00, Orchard 293.28, Brightwell 180.00 | 1,766.28 |
| Ines, for the Morvan job | −413.28 |
| Bank fees | −43.84 |
| Exchange differences | +7.15 |
| **Before your salary** | **1,316.31** |
| Your salary | −1,200.00 |
| **Left over** | **116.31** |

Two things to know about that figure:
- 473.28 of the sales was work you did at the end of October and billed in November. November's own work did not cover your salary.
- It has no bill from Hollis for the November books, because I have not seen one. Their October bill was 300.00. Another like it would turn November into a loss of about 184. Company tax is not in the figure either.

The bank rose by 4,950.11 in November, but that is not profit. Most of it was customers paying older invoices.

**How we stand on 30 November (in pounds)**

In the bank: **13,355.51**. Of this, 430.00 is Norrland's until you do the job.

| | Pounds | Due |
|---|---|---|
| **Owed to us:** Quill & Stone 0000398 | 360.00 | 13 September, **late** |
| **Owed to us:** Orchard INV-0418 (390 dollars) | 296.40 | 12 December |
| **Total owed to us** | **656.40** | |
| **We owe:** Ines ID-2026-34 (480 euros) | 415.20 | 13 December |

The books also show 548.40 of VAT owed.

**What to do**
1. Pay Ines the 480 euros by 13 December.
2. Ask Hollis whether a bill for November is coming. Unless you reopen November, it has to go into December.
3. Send Norrland the short receipt. You could write: "We received 500.00 euros from you on 17 November 2026, paid ahead for the subtitling job in December. No UK VAT is charged. We will take it off the invoice."
4. Get Norrland's VAT number before you bill them.
5. Speak to Priya about the 360.00, if you wish. It is now 11 weeks late.
6. FreshBooks is paid until the end of December. Before it ends, ask Hollis whether they need anything more from it.

**If you or Hollis need November again**
- The page is http://127.0.0.1:8910/app/close?period=2026-11 (it opens only on the office computer).
- For Hollis's files, press **Download the accountant package for November 2026**. I have not opened that package myself.
- If something in November really must change, use **Request reopening** on the same page. As the owner, you should be able to approve it yourself. I have not tried this.

The next bank list should start on 1 December at 13,355.51. The diary is up to date.

---

# Message 8: 30 November 2026 (the date in the office Pantry; no other date was given)

**You would not lose any figures, but going back would mean typing.** FreshBooks still stands at 31 October, so all of November would have to be entered again by hand. You would also leave behind Pantry's own history: who did what, the finished bank checks and the closed month.

I have made the folder: `/root/larkfield/way-out`. I read the books before and after, and nothing in them changed.

**I tried it.** I rebuilt your November from these files in a separate bookkeeping program that has nothing to do with Pantry. Every balance came out the same, and so did the bank. It also accepted a fresh start on 1 December. I have not tried a real online service, because that needs an account.

**What is in there** (as of the evening of 30 November)
- your customers and suppliers
- every account with its balance
- who owes us, whom we owe, and Norrland's 500 euros
- every November entry, invoice, bill and bank line
- the Morvan and Orchard PDFs, Ines's bill, the bank's lists and Hollis's papers
- copies of all the FreshBooks files we have, back to November 2023
- `READ-ME-FIRST.txt`, which explains each file and lists the steps

**What is not in there**
- PDFs of your invoices from before November, and any receipts kept in FreshBooks
- Brightwell's November invoice as a PDF (its figures are there)
- Pantry's own history and the original wording of the entries; the wording in the files is mine
- the VAT returns, which Hollis has
- VAT numbers for Norrland and Müller
- anything after 30 November

**What to do now, before FreshBooks runs out**
1. In FreshBooks, download the PDFs of your old invoices and any receipts. Save them in `way-out`. This matters most, because we have no other copy here.
2. Ask FreshBooks how long you can still sign in after it ends. I could not find a reliable answer.
3. Open http://127.0.0.1:8910/app/close?period=2026-11 on the office computer. Press **Download the accountant package for November 2026** and save it in `way-out`. It holds the original wording and the history. I can't download it for you, but the button worked in my practice copy.
4. Ask Hollis if they need anything else from FreshBooks.
5. Copy the whole folder to your other computer. It holds customers' addresses, so keep it private.

**If you ever move to another service**
1. Start on the first day of a month. The files as they are fit 1 December. For a later date, ask me to make them again.
2. Load the customers, suppliers, balances, open invoices and open bills. Each service wants its own column names, so expect some fitting.
3. Enter Norrland's 500 euros as money paid ahead.
4. Set the next invoice number to INV-0419, and switch off reminders for Quill & Stone.
5. Compare with these figures: bank 13,355.51, owed to us 656.40, we owe 415.20, VAT owed 548.40, paid ahead 430.00.
6. Let Hollis check before you enter anything new.

**If you went back to FreshBooks,** you would type in three invoices, one new bill, the payments in and out, the two amounts paid ahead, the fees, your membership and your salary. The read-me lists each one.

**One warning:** do not open the numbered files in Excel and save them. It drops the zeros in front, so invoice 0000398 becomes 398. Work on a copy.

Once steps 1 to 4 are done, I know of no reason to keep paying for FreshBooks. The diary is up to date.

---

# Message 9: 30 November 2026 (the date in the office Pantry; no other date was given), last message

Done: every message I wrote to you is in `/root/larkfield/work/messages.md`, in order and by date, with the one approval link replaced by [link]. There was never a separate part for your friend, only things I asked you to pass on.
Nothing of mine is running any more: my practice copy was already stopped, I found no other program of mine, and the real books are still running.
