Hi Juno,

Both bills are written in Pantry, but **neither has been emailed yet**. Pantry wants your okay before it emails a customer. Cobble's monthly bill also needs you: my access doesn't let me set up repeating bills, so the steps are below.

## 1. Your okay for the two emails

| Bill | For | Amount | Dated | Due | Look at it first | Give your okay |
|---|---|---|---|---|---|---|
| INV-0001 | Cobble & Co, "Monthly photography, April 2027" | $350 | 1 April | 15 April | [the bill](PANTRY/api/pantry/invoice-documents/ID/pdf) | PANTRY/agents/approvals/ID |
| INV-0002 | Margot Delacroix, "Engagement session" | $600 | 2 April | 16 April | [the bill](PANTRY/api/pantry/invoice-documents/ID/pdf) | PANTRY/agents/approvals/ID |

Sign in to Pantry first, then open the links.

**What you agree to when you press Approve:** Pantry emails that one bill to that one customer. The email can go out right away and can't be called back. If the bill is still unpaid, Pantry also sends reminders 3 days before the due date, on the day, and 7 days after.

- Both links stop working on **Monday 5 April at 9:01 in the morning**.
- Please don't also press "Send invoice" inside Pantry, or the customer could get the bill twice.

**Check these before you approve:**
- **How to pay.** Each bill says: "How to pay: Zelle to juno@example.com, or by check." It gives no address for mailing a check. If you want one on it, send it to me first.
- **Cobble's wording.** Your Wave files don't show what Cobble's bill used to say, so "Monthly photography" is my guess.
- **The link in the email.** The email should have the bill attached as a PDF, plus a link to a web page. Your Pantry's address (127.0.0.1) only opens on this computer, so I expect that link won't work for Cobble or Margot. The payment line is in the PDF, not in the email text. I can't see the mail settings, so please ask whoever set up your Pantry: "Is the PDF attached, and does the link open for customers?"

If something is wrong, don't approve. Tell me, and I'll cancel that bill and write a new one.

## 2. Cobble's bill every month from May

Open PANTRY/app/sales?tab=recurring and press **New recurring invoice**. Fill in:

- **Customer:** Cobble & Co
- **Repeats:** Every month
- **First invoice date:** 1 May 2027 (not April, that one is already written)
- **Last invoice date:** leave empty
- **Payment terms (days):** 14
- **Each invoice:** Is issued and emailed automatically
- **Description:** Monthly photography
- **Quantity:** 1
- **Rate:** 350
- **Income account:** 4000 · Photography sales
- **Sales tax code:** Exempt / not taxable
- **Memo on each invoice:** How to pay: Zelle to juno@example.com, or by check.

Press **Save recurring invoice**, then **Approve automatic sending**. Without that second button nothing goes out by itself.

**What you agree to:** on the 1st of every month Pantry writes a $350 bill to Cobble, due on the 15th, and emails it without asking you again, until you pause or end it. Pantry has to be running for that. If it is off on the 1st, the bill goes out once it is running again.

## 3. Then write to me

I can't see by myself when you have pressed a button. Tell me when you're done, and I'll check that both emails were accepted for sending. I can't see your repeating bill, so please tell me what it shows next to "Next invoice". It should be 1 May.

Your "Signed off" shows on my side too. With these two bills, customers now owe you $4,080: Brightside $450, Harriet $480, Lucia $2,200, Cobble $350 and Margot $600. Nolan's $50 is still kept for his next order.
