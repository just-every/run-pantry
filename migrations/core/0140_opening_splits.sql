-- An invoice, bill or credit that moves in open is one amount. This keeps what
-- the amount is made of: its income or cost accounts, its value before tax and
-- its tax by code. The opening entry stays as it was signed. Only the cash
-- basis reads this, and only from a row that counts.
CREATE TABLE pt_opening_splits (
 item_kind TEXT NOT NULL CHECK (item_kind IN ('invoice', 'bill', 'vendor-credit')),
 item_id TEXT NOT NULL,
 -- The open amount the lines add up to. A changed item no longer counts.
 open_cents INTEGER NOT NULL CHECK (open_cents > 0),
 lines TEXT NOT NULL CHECK (json_valid(lines)),
 evidence TEXT NOT NULL,
 -- Whether the tax returns of the old books counted this tax: when the item is
 -- paid (so not yet), or already on its own date. Unknown until someone says.
 earlier_returns TEXT CHECK (earlier_returns IN ('when-paid', 'when-invoiced')),
 -- 1 while an owner still has to say in which period money already moved counts.
 waits_for_owner INTEGER NOT NULL DEFAULT 0 CHECK (waits_for_owner IN (0, 1)),
 -- The first day this item may count, chosen by the owner for an earlier period.
 counts_from TEXT,
 counts INTEGER NOT NULL DEFAULT 0 CHECK (counts IN (0, 1)),
 recorded_by TEXT NOT NULL,
 recorded_at TEXT NOT NULL,
 revision TEXT NOT NULL,
 PRIMARY KEY (item_kind, item_id),
 CHECK (counts = 0 OR (earlier_returns IS NOT NULL AND waits_for_owner = 0))
);
