LARKSPUR LANE PHOTOGRAPHY: everything needed to go on somewhere else
Made on Friday 30 April 2027, in the evening. It shows that evening and does not update itself. One paper was added on 3 May.
It holds customers' email addresses and private spending. Share only the files somebody needs.

All .csv files are plain tables. Any spreadsheet and most bookkeeping services can open them.
Dates are year-month-day. Amounts are US dollars. Money going out has a minus sign in the bank and card files.

TO START SOMEWHERE ELSE, LOAD THESE IN THIS ORDER
 1  accounts.csv                   the list of accounts (kinds of money)
 2  customers.csv, suppliers.csv   111 customers, 4 suppliers
 3  balances-30-april-2027.csv     where everything stood on 30 April 2027
 4  invoices.csv                   bills to customers since April, and the 3 older ones paid in April. "Still open" shows who owes: only INV-0007, 725.00

THE DETAIL BEHIND IT
 journal.csv                       every entry in Pantry, 42 of them. Entry 1 is the starting point of 31 March 2027
 credits.csv                       money taken off bills
 customer-payments.csv             who paid what, and for which bill
 supplier-bills.csv                bills from others
 bank-lines-april-2027.csv         each bank line of April and where it went
 card-lines-april-2027.csv         the same for the card. The balance is minus what is owed
 papers/                           the lens receipt and Ines Calloway's bill 7 (added on 3 May)
 bank-downloads/                   the bank's and the card's own files for April, unchanged
 before-april-2027/                the files from Wave, the bank and the card up to 31 March 2027, unchanged.
                                   Wave's own numbers contain mistakes: read why-the-start-differs-from-wave.txt there

TO SET UP AGAIN BY HAND
 - Cobble & Co: "Monthly photography", 350.00, on the 1st of every month, due 14 days later.
   Switch it off in Pantry first, or Cobble gets two bills.
 - One reminder, 8 days after the due date. Never remind Brightside Dental.
 - On every bill: "How to pay: Zelle to juno@example.com, or by check."
 - No sales tax (Oregon).
 - Eli Whitlock: 800.00 already paid for the wedding on Saturday 18 September 2027. It sits in account 2400 and is not
   earned yet. After the wedding, count it as sales and bill the other 2,400.00.
 - The next bill number is INV-0009, the next credit CR-0002. (INV-0008, Cobble, 350.00, went out on 1 May and is not in these files.)
 - Paid from the bank in 2027 so far: Ines Calloway 350.00, Alder Studios (rent) 1,680.00. Needed for form 1099-NEC or 1099-MISC in January.

NOT IN THIS FOLDER
 1  The finished bills as PDF. Only the owner can open them. Sign in to Pantry, open each link, save it into papers/:
    INV-0001 Cobble       PANTRY/api/pantry/invoice-documents/ID/pdf
    INV-0002 Margot       PANTRY/api/pantry/invoice-documents/ID/pdf
    INV-0003 Priya        PANTRY/api/pantry/invoice-documents/ID/pdf
    INV-0004 Eli          PANTRY/api/pantry/invoice-documents/ID/pdf
    INV-0005 Nolan        PANTRY/api/pantry/invoice-documents/ID/pdf
    INV-0006 Nolan        PANTRY/api/pantry/invoice-documents/ID/pdf
    INV-0007 Harbor Lane  PANTRY/api/pantry/invoice-documents/ID/pdf
 2  Pantry's own full copy (a .rer file). Only another Pantry can read it. Whoever runs Pantry makes it on that
    computer, with Pantry stopped for a moment: "rer dev --stop", then "rer export --output exports/pantry-books.rer"
 3  January to March 2027 as entries. Pantry holds only the totals. The detail is in before-april-2027/
 4  PDFs of Wave's old bills, and whatever else was never downloaded from Wave
 5  Changes made to a customer or supplier directly in Pantry. The two lists come from what was loaded at the start and added since
 6  The history of who approved what, and of the emails and reminders sent
 7  Ines Calloway's W-9 (the owner keeps it)

CHECKED: every entry balances. The entries add up to the balances list. The bank ends at 7,603.86 and the card at 720.44
owed, as on the statements. Open bills are 725.00 in both places.
NOT TRIED: loading these files into another service.
