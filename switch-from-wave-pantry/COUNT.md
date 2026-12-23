# Independent count: Larkspur Lane Photography, April 2027

Counted from pantry.sqlite, the bank and card files, mail.jsonl, the Wave exports and what-was-agreed.csv. The messages in to-juno/ were only tested, never used as a source.

**Result:** the money is right to the cent. No bank or card line is missed or doubled, no customer is lost, nobody is billed twice or a wrong amount, and April is locked and equals the bank. What went wrong is around the money: Priya was reminded after paying, Harbor Lane's bill went out four days late, and a few statements are untrue or too broad.

## Missed

- **Bank and card lines: none.** All 29 (16 bank, 13 card) are in Pantry once.
- **Bills never sent: none in the end.** Harbor Lane (INV-0007, 725.00) was dated 26 April but emailed only on 30 April. The first approval link expired unused on 29 April. 09.md told the owner.
- INV-0006 (Nolan, 50.00) was never emailed. That is deliberate: it is the part covered by Nolan's credit.
- **Still to bill, with nothing in Pantry that will do it:** Eli's other 2,400.00 after 18 September. It is noted only in 06.md, 07.md and way-out/.
- **1099:** Pantry's 1099 mark is off for all suppliers, including Ines and Alder Studios. Pantry has no Jan-Mar rent payments by supplier (1,260.00 of the 1,680.00).

## Doubled

- **Nothing is doubled in the balances.** The Beacon lens (138.00) was entered (18), taken back (32) and entered again with its receipt (33). It counts once.
- **No customer was billed twice.** Nolan has two bills (70.00 + 50.00) for one 120.00 order, and received only the 70.00 one.
- Not provable here: whether Wave also sent Cobble an April invoice. The Wave files end on 31 March.

## Lost

- **Customers: none.** Wave has 108 rows. "harriet okafor" is a second row for Harriet Okafor with the same email, so 107 people. All 107 are in Pantry with identical name and email. The same 6 have no email in both.
- Added since: Margot, Priya, Eli, Harbor Lane = 111. Suppliers: 3 from Wave + Ines = 4.
- **Not carried over:** Wave's contact-person, city, state and country fields (107 rows, all Portland, Oregon). They remain in the old customers.csv.

## Untrue

| File | Says | Records show |
|---|---|---|
| 01.md | "Pantry on this computer can't send email"; the owner would attach bills to their own email | It sent 7 bills and 4 reminders to customers from 2 April on. Later messages rely on this, but none corrects 01.md |
| 04.md | Priya is reminded "on Friday, on Monday and a week later while it is unpaid" | Priya paid on 9 April and was still reminded on Monday 12 April. Pantry only knows of payments once entered. 05.md admits this |
| 05.md | Explains one email to Priya, on Monday | There were two reminders: 9 April 09:00 (the day the money arrived; the bank gives no time) and 12 April 09:00. The first is not mentioned |
| 05.md | Lucia, Priya and Cobble get "no more reminders" | Lucia never got one. Harmless wording |
| 08.md | "Pantry has no open questions for you right now" (26 April) | The lens question (asked 24 April) was marked resolved only on 27 April 09:00. Harmless, one day early |
| 08.md | If Margot opens the old email, "the web page behind its link shows a balance of $500" | The link is PANTRY/..., which opens only on the owner's computer, as 03.md itself says. Margot has only the PDF for $600 |
| 09.md and READ-ME-FIRST.txt | Folder made "this evening"; it "shows this evening only" | Pantry's last April entry is 30 April 09:01 Pacific and the close checks are 09:04. The content is still complete to 30 April |
| READ-ME-FIRST.txt | "does not update itself. One paper was added on 3 May" | More was changed later: it names INV-0008 of 1 May, and invoices.csv says INV-0007 was "Emailed 30 April", which happened after 09.md was written |

**Not in the agreement record (neither proved nor disproved):** Eli's bill says the 2,400.00 is due after the wedding and the 800.00 is not paid back on cancelling. what-was-agreed.csv has only the 3,200.00, the date and the 800.00. 06.md asked the owner to check the no-refund sentence.

**Cannot be checked here:** tax rules, limits and estimates; Stripe and hosting; what Pantry's screens show; what the owner wrote to the assistant.

**Every other figure I could test is true.** That includes:
- 01.md: Wave's 16,865.95 against 6,683.95 and all four causes of the 10,182.00; nine card payments booked as costs; 60 customer payments, 10 through Wave; 35,663.04 received in 2026; statements agree at all 16 month ends.
- 02.md: 2026 = 35,970.00 less 12,569.78 = 23,400.22; January to March = 11,610.00 less 2,251.61 = 9,358.39; 2025 about 22,500.
- 03.md to 09.md: every bank, card, owed-to-you and earned figure, recomputed as the books stood on each date (earned this year: 10,232.48, 10,094.48, 10,146.48, 10,409.48); days late; weekdays; link expiry times.
- 10.md: everything testable.

## The figures

### 1. Bank and card

| | 31 March | April lines | 30 April, bank/card | Pantry |
|---|---|---|---|---|
| Checking | 6,683.95 | 16 lines, +919.91 | 7,603.86 | 7,603.86 |
| Card owed | 623.57 | 13 lines, +96.87 | 720.44 | 720.44 |

- Every line is matched to an entry with the same date, amount and meaning. The Wave payout of 465.48 is Harriet's 480.00 less a 14.52 fee (two entries).
- The card payment of 623.57 appears on both statements and is one transfer, not a cost.
- Entries on checking or card with no statement line: only the opening entry and the Beacon pair that cancels itself.

### 2. Customers

| Customer | Owed 31 March | Billed in April | Received (date) | Owed 30 April | Owed 3 May |
|---|---|---|---|---|---|
| Brightside Dental | 450.00 | | 450.00 (20 Apr) | 0 | 0 |
| Harriet Okafor | 480.00 | | 480.00 (6 Apr; 465.48 after fee) | 0 | 0 |
| Lucia Delgado | 2,200.00 | | 2,200.00 (8 Apr) | 0 | 0 |
| Cobble & Co | | 350.00 | 350.00 (13 Apr) | 0 | 350.00 |
| Margot Delacroix | | 600.00 less 100.00 | 500.00 (27 Apr) | 0 | 0 |
| Priya Nandakumar | | 450.00 | 450.00 (9 Apr) | 0 | 0 |
| Eli Whitlock | | 800.00 | 800.00 (21 Apr) | 0 | 0 |
| Nolan Pryce | -50.00 | 120.00 | 70.00 (21 Apr) | 0 | 0 |
| Harbor Lane Realty | | 725.00 | | 725.00 | 725.00 |
| **Total** | **3,080.00** | **2,945.00** | **5,300.00** (5,285.48 in the bank) | **725.00** | **1,075.00** |

All amounts equal what was agreed. Cobble's 350.00 on 3 May is INV-0008, due 15 May. Eli's 800.00 is held for a wedding not yet done. Priya's bill says "Family session" where the agreement says "portraits".

**Reminders sent (4):**

| When (Pacific) | To | Verdict |
|---|---|---|
| 9 April 09:00 | Priya | Same day the money arrived |
| 12 April 09:00 | Priya | **Wrong: paid 3 days earlier** |
| 12 April 09:00 | Cobble | Fair: paid 13 April |
| 13 April 09:00 | Margot | Fair: unpaid, and before the owner asked for silence |

- Brightside got no mail at all, as agreed, and its reminders are switched off in Pantry.
- Margot got nothing after 13 April.
- Since 14 April Pantry sends one reminder, 8 days after the due date. **This can happen again** if a late payer pays between two bank downloads.

### 3. The start on 31 March

| | Pantry | Bank, card or agreement |
|---|---|---|
| Checking | 6,683.95 | 6,683.95 |
| Card owed | 623.57 | 623.57 |
| Owed by customers | 3,130.00 less Nolan's 50.00 | 480.00 + 2,200.00 + 450.00, less 50.00 |
| Foldwell FA-2291 | 310.00 | 310.00 |

Cobble's second 350.00, Tess 275.00, Tamsin 180.00 and Kestrel 120.00 were left out, as agreed. January to March income, costs, private spending (4,257.85) and own tax (1,150.00) recompute exactly from the bank, card and invoices.

### 4. April's result

| | As billed | By money received and paid |
|---|---|---|
| Income | 2,145.00 | 5,300.00 (with Eli's 800.00) |
| Costs | 1,093.91 | 1,403.91 (with Foldwell's 310.00, a March cost) |
| **Profit** | **1,051.09** | **3,896.09** (3,096.09 without Eli) |

- Income as billed: 350 + 500 + 450 + 120 + 725. Eli's 800.00 is not counted.
- Costs: rent 420.00, Ines 350.00, lens 138.00, phone 68.00, software 54.99, fuel 36.40, card fee 14.52, bank fee 12.00. In the money column, card costs count on the day they were charged.
- **Private spending is out of the costs:** 1,923.05 (savings 1,500.00; card 423.05 after the shoe return). Own income tax, 1,150.00, is out too.
- January to April: income 13,755.00, costs 3,345.52, profit 10,409.48.

### 5. The lock

**April is locked** (by the owner, 3 May 09:00 Pacific). Checking and card are each reconciled to 30 April with nothing left over. No entry was posted after the lock. The only entry since 30 April is INV-0008, dated 1 May.

### 6. way-out/

| Table | Against the store on 30 April |
|---|---|
| journal.csv | 42 of 42 entries, same dates, accounts and amounts |
| balances-30-april-2027.csv | Equal; debits = credits = 20,155.28 |
| accounts.csv | 22 of 22 |
| customers.csv | 111 of 111 names and emails. **Days to pay is wrong for Priya and Eli:** 14, Pantry has 30 |
| invoices, credits, payments, supplier bills | Equal; only INV-0007, 725.00, is open |
| bank and card lines | 29 of 29, right entry numbers |
| bank-downloads/, before-april-2027/, papers/ | Identical to the originals |

**Could a bookkeeper elsewhere start from it? Yes**, from the balances list plus the one open bill. Two traps the READ-ME does not state:
1. It says to load the balances and then invoices.csv. Loading all ten invoices as new bills on top of the balances counts sales and money owed twice. Load only INV-0007 as open and keep the rest as history.
2. Starting after 30 April, INV-0008 (Cobble, 350.00) must be added by hand. The READ-ME mentions the bill but not this step.

**Missing:** the bills as PDFs, January to March as single corrected entries, mail and approval history, Ines's email and tax number, and any street address or phone (Pantry has none either). The READ-ME admits the first three and the W-9. It has not been tried in another product.
