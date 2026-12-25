**Questions from Pantry**: Pantry checks your books for what doesn't add up and asks you, one plain question at a time, by email first. Your answer files it. Nothing in the books changes until you answer.

## What Pantry asks about

About once an hour (and whenever someone chooses **Check the books now**), Pantry looks for:

- **A deposit nothing explains**: money came in and nothing in the books is matched to it after a few days (5 by default). Pantry offers the open invoice of that amount, a transfer from your other account, or how you filed the same payer before.
- **A payment with no category**: money went out and is still unfiled after two weeks (14 days by default), so it is missing from your reports. Pantry offers how you filed that payee before, a bill of that amount, or the categories you use most.
- **A payment or deposit you already recorded**: the books hold an entry for the same amount on the same account within ten days, or the check number the bank line names. Nothing is missing, so Pantry asks you to match the two and offers nothing that would record the money again. One entry accounts for one bank line: with two equal charges and one recorded payment, Pantry asks you to match one and calls the other missing. If the entry is not this money, pick a category in Pantry or say what it was in your own words.
- **A cost without its receipt**: a posted bill, or spending from a bank or card filed as a cost, with no receipt or recorded reason after the same age. Costs under the receipt amount ($75.00 by default) are left alone.
- **The same payment twice**: two payments to one vendor of the same amount within ten days, or two charges from one payee of the same amount within three days. Pantry does not ask about two payments that carry different references, or that settle different bills with their own vendor numbers. It asks when a reference is missing or the same, and always when both paid one bill.
- **A bank balance the books cannot reach**: the latest statement's closing balance against the books' opening balance for that account plus every transaction the bank sent since. Whatever is left over is money the bank has and the books cannot account for.

Months that are locked are left alone. Pantry asks one question per issue and closes it when the books supply the answer. Assigned cardholders can receive reminders on the same receipt question.

## Answer by email

Book questions go to the owner unless the question has an assigned recipient. The email says what doesn't add up, shows the record, and lists the answers by number, each with what it changes, for example *Files it to 6200 Software and subscriptions. October net income $9,840.00 → $9,785.01.* The link opens that exact record in Pantry.

If you have set up your **Pantry address** (**Settings › Receipts**), the question comes from your books with that address to reply to:

- Reply with the **number** to pick that answer. Add **always** (for example `2 always`) and Pantry also makes a bank rule, so the next ones from that payee file themselves.
- For a receipt question, reply with the **receipt attached**.
- Or reply **in your own words**, like *that was my lunch, I'll pay it back*. With an AI model key (below), Pantry reads your answer into one of the answers.

An answer by email is kept with the question, marked with the address it came from, and waits there. Pantry emails you once to say so. Open the question in Pantry and choose **Yes, do it** to file it or attach the receipt, or **Not that** to leave it. If another reply arrives while you read, Pantry shows you the question again first. An email's From address can be written by anyone, so a reply of "yes" does not settle it; the question shows in the app until someone who may answer it does. Pantry sends no reminders meanwhile. Out-of-office notes, bounces and bulk mail answer nothing.

Email replies are scoped to the recipient. On this computer, upload the receipt from the question in Pantry. On RER Managed hosting, cardholders use the private upload link.

## Request receipts from cardholders

In **Questions › Cardholders**, the owner chooses a linked
card by its last four and saves the cardholder’s email after confirming their
consent. Each email identifies the charge and includes a private upload link
for a photo or PDF. With a routed Pantry address, the cardholder can also reply
with the file attached. The upload link works without a Pantry sign-in and
expires after 30 days. Removing or changing the assignment revokes the old link.
Backups keep the assignment and consent record. After restoring, the owner
must confirm consent again to resume cardholder emails.

In **How Pantry asks**, set the threshold, the number of days before the first
request, and the reminder interval (seven days by default). Automatic email
attempts count toward the daily limit, including requests the provider refuses.
When a statement charge and posting cannot be matched one to one, the owner
handles the receipt in Close. A text reply stops reminders for
that charge. The charge remains an exception in **Close › Receipts** until the
receipt arrives or someone with the post grant records a waiver and its reason.

## Answer in Pantry

Open **Questions**. The oldest open question is at the top, beside its record; the rest wait in **Still to answer**.

- Choose an answer and Pantry shows what it changes. **File it** files the transaction; tick **Always file this payee the same way** to make a bank rule too.
- **Something else: file it to** files a payment or deposit to any category.
- For a receipt question, **Upload the receipt**, or choose **There is no receipt** and say why (this needs the post grant).
- **Or tell Pantry in your own words** works as it does by email: with an AI model key, Pantry reads it and waits for **Yes, do it**.

Each question keeps its conversation: what Pantry asked, every answer by email or in Pantry, and what Pantry did.

## AI model key

Pantry checks with built-in rules and says so. With the installation's own AI model key (**Settings › Receipts**, the same key that reads receipts) it also reads answers written in your own words and guesses the category of a payee it has never seen. The model only ever picks one of the answers or one of your categories, and nothing is filed until you say yes. RER Managed hosting has no outbound connection for AI providers yet and says so in one line.

## When you pause or stop agents

**Pause agents** on the **Agents** page also stops Pantry's own AI. So do Pause and Stop in your Business. It does not matter whether you have connected an agent.

| Stands still | Goes on |
| --- | --- |
| The hourly check and **Check the books now** | Your bank rules, bank feeds, and transfers that both statements show |
| New questions, their emails and follow-ups, also those to cardholders | Reminders to customers, and recurring invoices, bills and journals |
| Filing under your standing permissions | Reports, payroll and webhooks |
| Reading receipts and answers with your AI model key | Everything a person enters, answers or asks in Pantry, and emailed answers by number |

Work that is under way when you press is not saved. An email the provider already has cannot be called back. The **Questions** and **Receipts** pages say why Pantry's own AI stands still.

Answers in your own words and receipts that arrive meanwhile are kept, and you can deal with them yourself. When you resume, Pantry takes up what is still open within about half an hour. It reads each one once and checks the books again as they are then. If the AI model was asked and its answer got lost, Pantry does not ask it a second time. That receipt or answer waits for you.

To start it again:

- **Paused in Pantry:** the owner chooses **Resume agents** on the **Agents** page.
- **Paused in your Business:** resume there. If both are paused, resume both.
- **Stopped in your Business:** a Stop ends the link, so nothing there can start Pantry's own AI again. The owner chooses **Let Pantry's own AI go on** under **Questions**. After that, **Pause agents** in Pantry holds it as before.

An agent policy that ran out does not stop Pantry's own AI, and neither does a missing one.

## At month end

**Close** shows the month's questions as one thread: the next open one to answer right there, and every other one with its answer or why it is still open (emailed with no answer yet, or waiting for your yes). The check **Pantry's questions answered** must pass before the month locks, and the accountant package carries the thread.

## How Pantry asks

The owner sets, on the Questions page, whether new questions are emailed, how many a day, after how many days a deposit or an unfiled payment is worth a question, and the receipt amount.

In **How Pantry asks**, turn on **Follow up on unanswered bank questions** and set the days before the reminder and the escalation. The suggested delays are three and seven days. Pantry counts from when it asked the question or the assignee last changed. It adds one reminder for the assignee to the conversation. Saving with both follow-ups and question emails on also authorizes one email attempt if the recipient still has full access. An unanswered deposit or detected transfer then moves to the top of the owner's **Overview › Needs attention**, with a link to the conversation. A question that is settled or waiting for confirmation of an answer leaves escalation. Reminders and escalation leave the books untouched. Backups carry the schedule and conversation history. After a restore, the owner saves the settings again to authorize reminder emails.

## Questions for your accountant

Invite an accountant in Settings › People and permissions. From a bank transaction, journal entry,
report figure or its source record, choose **Ask accountant**, choose the invited
accountant and write the question. Pantry keeps the exact record and its date and
amount (or the report, period, basis and figure) with the thread. Existing agent
questions can also be assigned to that accountant.

The accountant answers in Questions or in the month's close. With a mail provider
and a routed Pantry address, the assigned accountant can reply to the question's
email. The emailed answer is kept with the question and settles it once the
accountant, or anyone else who may answer, chooses **Yes, do it** in Pantry.
The saved answer names who said yes and the address it came from. Removing the accountant's
access prevents later email replies. A plain question records an answer without
posting an entry; the agent's filing questions retain their offered changes and
posting grants. Open questions remain visible at close and prevent the lock.
