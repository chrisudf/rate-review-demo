# Rate Review

A demo tool for Australian mortgage brokers: is a client paying more than they need to?

It compares a variable home-loan rate with every rate lenders publish through the
**Consumer Data Right (CDR)**, and shows the saving in dollars.

- **Check one loan**: enter rate, balance, years left, LVR, purpose and repayment type, and
  whether the client needs an offset account. See the
  lowest matching published rates, the best rate at the client's current lender (a repricing
  ask), and the saving per month and year. Each offer also shows the lender's published fees,
  what is left in the first year after fees, and how many months the move takes to pay back.
  With a "Fixed rate ends" date, the page also estimates the break cost of leaving now, the
  rate the loan would roll to, and whether moving pays before the fixed term ends.
- **Scan a client book**: load a CSV of loans. Each variable-rate client is marked
  *Ask lender to reprice* (their own lender publishes a rate at least the threshold lower),
  *Refinance candidate* (only another lender does) or *OK*, sorted by annual saving, with the
  net first-year figure and break-even beside it. The file is read in the browser and never
  uploaded. Results download as CSV. Clients on a fixed rate that ends soon are listed first.

## How the data works

`rates/` is a small Python package (standard library only):

1. `cdr.py` reads the CDR register (`api.cdr.gov.au`) for every banking brand's public product
   endpoint, then fetches `RESIDENTIAL_MORTGAGES` products and their details. Product data is
   public: no credentials, no customer data. Each bank supports different API versions, so
   requests negotiate `x-v` from the bank's 406 reply.
2. `normalize.py` turns product details into flat rate rows and irons out how banks differ:
   LVR as `0.8` or `80`, fixed terms as `P2Y` or `P24M`, LVR bands written only in the product
   name, purpose or repayment type given only in the name. It drops rates that are not a fair
   comparison for an ordinary refinance: bridging, construction, lines of credit, green or
   upgrade top-ups, scheme and member-group loans (veterans, defence, essential workers),
   revert rates on fixed products, and rows where the name contradicts the fields.
3. `normalize.py` also picks, from each product's fee list, the fees every new borrower pays:
   one set-up fee of each kind (application or establishment, settlement, legal or documents)
   and the dearest yearly fee (package, service, account keeping). Fees that depend on what the
   borrower does (late payment, progress draws, rate lock, offset, valuation) are left out.
4. `build.py` writes `site/data/rates.json`. It reads the file it is about to replace first:
   `moves.py` compares the two for lenders that moved their variable rates together, and the
   record of those moves is carried from one file to the next (see "Revert rate from the
   contract").

```
python -m rates.build                       # fetch every lender (about 3 minutes)
python -m rates.build --save-raw raw.json   # keep the raw product details too
python -m rates.build --from-raw raw.json   # rebuild offline from a saved dump
```

### Best deal at one lender

On "Check one loan", type a lender (autocomplete knows names, CDR names and shorthand such as
"cba") to see its cheapest variable products and its cheapest fixed rate per term for that loan.
Lenders without usable data are still listed, marked "no rates", so a search explains the gap.

Two notes keep the answer from misleading, here and on the current lender's line of the check:

- **Hidden by the offset tick**: when the lender has a cheaper variable product without an offset
  account, it is named ("Without an offset account ANZ has a lower rate: 7.29%").
- **List price**: a rate a full point or more above the middle of the market for that loan (the
  median of every lender's cheapest match) is marked as possibly the price before discounts.
  ANZ's standard variable and Great Southern Bank are published that way.

### Lender panel

"Lender panel" at the top of the page lists every lender with rates. Tick the ones you can write
loans with: the lowest-rate table and the book scan's refinance candidates then come from those
lenders only. A client's current lender is always checked for a repricing ask, on the panel or
not. The choice is kept in the browser (`localStorage`); nothing is sent anywhere.

### Offset accounts

Tick "Offset account needed" (or put `yes` in an `offset` column of the CSV) to compare only
products an offset account can be linked to. That comes from the product's `OFFSET` feature or
its name; a name that rules it out ("No Offset Mortgage") wins. Products with offset carry an
"offset" chip in the tables either way. Where a lender offers offset on its variable rate only,
the fixed rates of that product are still listed as having it.

### Fixed-rate expiry

Give a loan a `fixed_until` date in the CSV (`2027-03-31` or `31/03/2027`, day first) and the
`rate` column is read as its fixed rate. While the term runs the loan is not flagged on the
rate gap alone, because leaving early has break costs:

- ending within the window (90 days by default): **Fixed rate ends in N days**, listed first,
  soonest first. The target is the variable rate to ask for at rollover: the lender's own best
  published rate, with a cheaper lender named in the note. The saving is against the rate
  the loan is estimated to roll to (below); with no estimate, no saving is stated.
- ending later: **Fixed**, with the date and an estimated break cost, or **Ask for a
  break-cost quote** when leaving early looks worth it (below).
- already ended: scanned as a variable loan, with a note to check the rate is the current one.

#### Revert rate estimate

Few lenders publish the rate a loan rolls to when its fixed term ends, but every fixed
product's comparison rate contains it: a comparison rate is the fixed rate for the term, then
the revert rate for the rest of 25 years, plus fees, on $150,000. The scan solves for the one
revert rate that makes those add up, using the fees it already collects, for each of the
lender's fixed products that fit the loan. The note gives the range ("est. to roll to
7.28–7.48%") and the saving is against the low end.

On the lenders that do publish a revert rate the result is within a few hundredths of a
percent where their figures are consistent. It is still an estimate: it depends on the fee
list being read correctly, it is the rate for a new loan today and not the client's contract,
and lenders with packages and basic products give a wide range.

#### Revert rate from the contract

Where the client's contract or the lender's expiry letter gives the rate, put it in a
`revert_rate` column (or "Rate after the fixed term" on the one-loan form) and it is used
instead of the estimate: the note reads "rolls to 7.49% (contract)" and the results CSV says
`contract` in `revert_rate_from`. It also prices a fixed loan at a lender the data has no
rates for.

Contracts often state the rate as the lender's reference rate less a margin. Write it that
way and the two are subtracted: `8.77 less 1.20`, `SVR 8.77% - 1.20%`, `1.20% off the SVR of
8.77%` all give 7.57%, and the note shows the working ("rolls to 7.57% (contract: 8.77% less
1.20)"). A margin alone (`SVR less 1.20%`) needs the reference rate from a `reference_rate`
column, or from your own table: "Reference rates" at the top of the page takes a lender's
reference rate for each kind of loan (owner occupied or investment, P&I or interest only),
and both tabs use it for that lender's loans. A rate on the row wins over the table, one
kind of loan never borrows another's rate, and with neither the estimate stands and the note
asks for the reference rate.

Lenders do not publish reference rates in the data, so the tool cannot look one up. There
are two tables, and your own wins for the same lender and kind of loan:

- yours, entered on the page and saved in the browser (`localStorage`), shared with no one;
- the shared one in this repository, for everyone who opens the site:
  `site/data/reference-rates.csv` (below). It holds eleven lenders as read from their own
  websites on 15 December 2026 (see "What the shared table holds" below). The scheduled
  refresh reads seven of them again from the lender's page and writes what changed; the
  other four are kept by hand (see "Reading the reference rates again" below). A note that
  used it says "shared reference rate of 2026-12-15".

"Export my rates" downloads your own table as `reference-rates.csv` for a spreadsheet, one
lender a line, and "Import a file" reads one back: on another computer, from a colleague,
or the shared file itself. A lender in the file replaces the same lender in your table and
the others stay; dates come across as they are, so an old entry is still flagged. Lender
names are matched as in a client book ("NAB", "Commonwealth Bank"), and the page says which
names it could not place.

```
lender,product,OO_PI,OO_IO,INV_PI,INV_IO,updated,source
Westpac,,9.33,,,10.14,2026-12-15,https://www.westpac.com.au/...
Westpac,Flexi First,8.68,,,9.49,2026-12-15,https://www.westpac.com.au/...
NAB,,9.27,,,,15/12/2026,
```

The columns are the lender, the product (blank for the lender's standard reference rates),
any of `OO_PI`, `OO_IO`, `INV_PI` and `INV_IO` in percent, the day the rate was checked
and, optionally, the page it came from. A file needs a lender column and at least one rate
column; the rest are optional. Headers are read loosely
("Lender" or "Bank"; "OO_PI" or "Owner occ. P&I"; "updated", "entered" or "date"), a rate
may carry a "%", and a date may be day first as a spreadsheet writes it. A row with no date
comes in undated, and is flagged until it is saved again. A lender on several lines is put
together.

The shared table is the same kind of file, `site/data/reference-rates.csv`: "Export my
rates" writes it, and it can be edited on GitHub or saved over from Excel. Lender names may
be written as in a client book ("NAB"); a name that matches no lender in the data is shown
in the table as "(not in the data)". The tests are stricter with it than the page is with
an import: every lender needs a rate that is a percentage and a date, a source must be a
web address, and a column they do not know is refused. The scheduled refresh does not touch the
file and publishes it with the rest of `site/`.

What the shared table holds: AMP, ANZ, Bank of Melbourne, BankSA, Bendigo Bank, CommBank,
ING, Macquarie, NAB, St.George and Westpac, each with the page the rates were read from.
The line with no product is the lender's standard reference rate; the others are products
with a reference rate of their own:

| Lender | Standard line | Product lines |
| --- | --- | --- |
| AMP | Standard Reference Rate | `Basic`, `AMP First` |
| ANZ | Standard Variable index rates | `Simplicity PLUS` |
| Bendigo Bank | Residential Variable and Investment rates | |
| CommBank | Standard Variable Rate (the same for Digi and Simple) | `Extra`, `Economiser`, `No Fee` |
| ING | Orange Advantage | `Mortgage Simplifier` |
| Macquarie | Standard and Investment Variable Rate | |
| NAB | Tailored (Standard Variable Rate) | `Base Variable` |
| St.George, Bank of Melbourne, BankSA | Standard Variable Rate | `Basic` |
| Westpac | Rocket (Variable Housing) | `Flexi First` |

Not in the table: lines of credit, SMSF and overseas-borrower rates, Macquarie's older
"Home Loan" rates (the sheet does not say which kind of loan each is for), and lenders that
publish no reference rate on a public page (Bankwest, BOQ and Suncorp among them, when
looked for on 15 December 2026). A client on a product that is not here needs the rate in
the book's `reference_rate` column or in your own table.

A product's own reference rate. A lender's basic products are often priced off a reference
rate of their own. A table can hold those beside the standard one: a line with the
product's name in the `product` column, or "Product" filled in on the page. A product's
rates are used when the loan names the product, in either of two places:

- the revert rate itself: `Flexi First less 0.80%`, `Simplicity PLUS rate less 0.50`;
- a `product` column in the book ("Flexi First Option Home Loan"), with the revert rate
  written as usual (`SVR less 0.80%`, or `less 0.80%`).

The name is matched as whole words, in any case, and the note says which rate was used
("shared Flexi First reference rate of 2026-12-15"). When the product is in a table but has
no rate for that kind of loan, the standard rate does not stand in for it: the margin is
left without a rate and the note asks for one. A product no table has is ignored and the
standard rate is used, so a name such as "Rocket" costs nothing. Your own line for a
product wins over the shared one, and a `reference_rate` on the row wins over both.

A reference rate moves with every rate change, so each entry
carries the day it was entered and the note repeats it ("reference rate listed
2026-12-15"). An entry more than 60 days old, or with no date, is still used but flagged:
"check" beside it in the table, a count in the section's heading, and "106 days old: check
it is current" in the note. Sixty days is `REFERENCE_STALE_DAYS` in `site/compare.mjs`: the
Reserve Bank's board meets about every six weeks, so by then at least one rate decision has
gone by. Saving the entry again, or changing `updated` in the shared file, clears the flag.
Take the rate from the lender's most recent letter or its website. The lines of the shared
file that the scheduled refresh reads from the lender's page are dated again by it every four
weeks while the page still shows the same figures, so they do not go stale.

The data cannot say what a reference rate is, but it can say when one probably moved. When
a lender changes its reference rate, every variable rate priced off it moves by the same
amount, so each build compares the lender's variable rates with the build before
(`rates/moves.py`). Rates are matched by product, purpose, repayment type, LVR band and loan
size; when more than half of the rates for a kind of loan moved by the same amount, that
is recorded in `rates.json` under `moves`:

```json
"moves": { "Westpac": [{ "on": "2026-12-22", "since": "2026-12-15", "OO_PI": -0.25, "INV_PI": -0.25 }] }
```

`on` is the day of the build that saw the move and `since` the build before, so the move
happened between the two. A kind of loan needs three matched rates to be judged on its own;
with one or two it follows the lender as a whole, and only if its own rates moved by the
same amount. One product repriced, or a new-customer discount changed, moves some rates and
not the rest and is not recorded. Moves are kept for two years.

The page uses the record in two places. A table entry made before a recorded move for its
lender and kind of loan is flagged like an old one, and the note says why: "the lender's
variable rates fell 0.25 by 2026-12-22: check it is current". On the one-loan page the
sentence adds what the loan would roll to if the reference rate moved by the same amount;
that figure is never used in a calculation. And under the table, "N lenders moved variable
rates in the last 90 days" lists them, whether or not you have an entry for them: these are
the reference rates worth looking up again. Entering the rate again clears the flag.

This is a hint, not a reading of the reference rate. Published variable rates are the rates
for new customers; a lender can move them all and leave its reference rate alone, or move
the reference rate and absorb it in the discounts. The record starts empty and fills from
the first refresh after this is merged.

A lender that cannot be reached has no rates until the next refresh, and one whose server fails on
single products is missing those, so there would be nothing to compare when they come back.
The build keeps the last variable rates of every product it could not fetch in `rates.json`
under `held`, with the day they were seen, and compares against them when the product
returns; the move is then recorded with that earlier day as `since` ("15 Dec 2026 to 5 Jan
2027" in the list). Rates are held only where the lender's fetch had an error: a product
missing from a lender that answered cleanly was withdrawn, and is dropped. They are held
for at most 180 days (`HOLD_DAYS`). The page does not use held rates: a product that could
not be fetched still has no rows to compare a loan with.

#### Break cost estimate

For a fixed loan with longer to run than the window, the scan estimates what the lender would
charge to end the term today, using the rule of thumb lenders describe:

    (the loan's fixed rate - the lender's current fixed rate for the time left)
      x balance x years left

and nothing when the lender's current rate is higher. The current rate is the lender's
cheapest published fixed rate for that kind of loan at the term nearest the time left. The
loan is flagged **Ask for a break-cost quote** when a variable rate is lower by the threshold
and, by the end of the fixed term, the saving leaves at least $500 after the break cost, plus
fees and switching costs if the target is another lender. Only the months left on the term
count, because after it the loan could move for free. The net and break-even columns include
the break cost, the note says how far ahead the client is by the end of the term, and the
largest gain is listed first.

The one-loan tab does the same sum for a loan with a "Fixed rate ends" date: the break cost
is added to every offer's costs, and the summary says how far ahead or behind the client is by
the end of the term.

This is a guide to which loans deserve a quote, not the quote. A lender works from its
wholesale funding rates on the day the loan was fixed and today, which are not public; the
estimate also takes the `rate` column to be the fixed rate and ignores the balance falling
over the term. Lenders with no published fixed rates get no estimate.

The sample book writes its dates relative to today (`{today+40d}`); a real CSV needs real dates.

### Columns of a CRM export

A book does not need the column names above. After a file loads, "Columns" shows which of its
headers feeds each field, matched from a list of names CRM and aggregator exports use
(`Client Name`, `Current Lender`, `Current Balance`, `Interest Rate`, `Loan Purpose`,
`Repayment Type`, `Fixed Rate Expiry Date`, `Settlement Date` and so on; the list is
`BOOK_FIELDS` in `site/compare.mjs`). Any choice can be changed, and is remembered in the
browser for files with the same headers. A needed field with no column is named in red.

- No years-left column: months left or the loan's end date is used instead.
- No LVR column: balance over property value is used.
- No purpose, repayment or years-left column: one value can be set for every row
  ("All owner occupied", "Assume 25 years for every loan").
- Values are read loosely: `$612,000.00`, `6.99%`, an LVR of `0.74`, a balance shown as a
  negative, `Investment - Residential`, `Interest Only (5 yrs)`, dates as `31 Mar 2027` or
  with a time of day.

The list of names was written without sample exports from the CRMs brokers use, so expect to
set a column or two by hand the first time, and add the names to `BOOK_FIELDS`.

### Clawback window

Lenders can take back the upfront commission when a loan is refinanced away soon after it
settles, commonly within the first 12 to 24 months; the terms vary by lender and aggregator.
Give a loan you wrote a `settled` date in the CSV and set the window (24 months by default,
0 to turn it off). For a refinance candidate inside the window:

- if the current lender publishes any lower rate, even under the threshold, the action becomes
  **Ask lender to reprice**, with the cheaper lender named in the note;
- otherwise it stays a **Refinance candidate** with a **Clawback window** tag.

A fixed rate ending inside the window gets the tag only when its lender has no rate to roll on
to. The tool does not estimate the clawback amount.

### Net saving

The saving after fees is the repayment saving, less the difference in yearly fees, less what it
costs to move:

- **Lender fees** come from the data (hover a fee to see which ones were counted; `$350+` means
  a fee with no fixed amount, usually legal costs "at cost").
- **Switching costs** are typed in: the current lender's discharge fee plus government
  registration fees. The $800 default is a placeholder, not a quote.
- **Yearly fees on this loan** are what the client pays each year today (`annual_fee` in the CSV), so
  leaving a packaged loan for a no-fee one counts in the move's favour.

- **Cashback offers** are listed under the lender's fees (hover for the bank's conditions) and
  are left out of the sums unless "Cashback offers" is set to count them. Counted, the amount
  for this loan comes off the cost of moving: the largest tier the loan fits by size and LVR
  ("$2,000 for loans from $400,000 to $699,999", "$2,500 for loans ≥$500,000 with LVR of
  less than or equal to 80%"), and nothing when it fits none. An offer whose wording names
  no tier counts at the low end of its published range. Two ways to count:
  - *loan lodged by a broker*: offers whose conditions say "applied for directly", "online
    application", "in branch" or that brokers are excluded are left out, and marked "direct
    only" in the table;
  - *client applies direct*: every offer counts.

  An offer that says nothing about the channel is treated as open to a broker, which is not
  the same as the bank confirming it. Offers for first-home buyers or for purchases only are
  left out, because every move priced here is a refinance; refinance-only offers therefore
  always apply. Where a bank publishes two amounts for the same loan sizes, the lower counts.
  An offer whose wording gives a closing date ("until the application deadline of 28
  February 2027") is dropped from the data once that day has passed, shows "closes 28 Feb
  2027" until then, and stops counting on the page the day after even if the data is older.
  Where the wording says how soon the loan has to settle ("must settle within 120 days of
  the loan application date", "settle by 30 April 2027"), the table says so, and an offer
  whose settle-by date has passed is dropped like a closed one. For a fixed rate about to
  end, the move settles when the term ends: a cashback that has to settle before that (the
  last day to apply plus the days allowed, or the settle-by date) is not counted, and the
  note says which day it missed.
  Where the wording says the cashback goes back if the loan leaves early ("50% of the
  cashback is repayable if the loan is discharged within 12 months"), the table and the
  book's note say so. The sums change only when "Expected stay" (one loan) or "Clients
  stay" (the book) is filled in: a stay shorter than the bank's period takes the repayable
  part off the cashback counted (half of it for "50% repayable", all of it where the wording
  gives no share), and the note says how much was left out. Blank, nothing is taken off.
  A `stay_months` column in the book (`6`, `18 months`, `2 years`) says it for one client
  and wins over "Clients stay" for that row: a client who is selling in six months can be
  marked without changing the rest of the book.

A reprice at the current lender has no switching cost and earns no cashback. Neither does a
move to another brand of the same banking group: it is a full refinance, with its switching
cost and fees, but banks pay cashbacks for a loan that comes from outside ("external
refinance", "refinance from another financial institution"). The table then reads "not for a
loan already with this banking group", and the book's note says which group. The groups:

| Group | Brands in the data |
| --- | --- |
| Westpac Group | Westpac, St.George, Bank of Melbourne, BankSA |
| Commonwealth Bank | CommBank, Bankwest, Unloan |
| NAB | NAB, Ubank |
| ANZ | ANZ, ANZ Plus, Suncorp Bank |
| BOQ Group | BOQ, Virgin Money, ME Bank, BOQ Specialist |
| Bendigo and Adelaide Bank | Bendigo Bank, Up |
| NGM Group | Greater Bank, Newcastle Permanent |
| Teachers Mutual Bank | Teachers Mutual Bank, Firefighters Mutual Bank, Health Professionals Bank, UniBank |
| P&N Group | P&N Bank, BCU Bank |
| MyState | MyState Bank, Auswide Bank |
| Community First Bank | Community First (CommFCU), Easy Street |
| Police Bank | Police Bank, Border Bank |
| AMP Bank | AMP, AMP Bank GO |

The list is `LENDER_GROUPS` in `site/compare.mjs`. White-label brands that only share a
funder (Qantas Money, NRMA, Tiimely Home and others funded by Bendigo and Adelaide Bank) are
not grouped, so a cashback can still count between them.

The book scan still flags on the rate
gap alone; a candidate whose first year is negative after fees gets a note saying so.

### Scheduled refresh

`.github/workflows/refresh-rates.yml` runs every Tuesday and Friday at 06:00 Brisbane time.
To run it at any other time: Actions tab, "refresh-rates", "Run workflow", or
`gh workflow run refresh-rates.yml`. It takes about three minutes. It runs the tests, fetches every lender, and runs `python -m rates.check`
against the file before: fewer than 70% of its rows or lenders, or implausible rates,
fails the run and the old data stays online. The build also notes which lenders moved their
variable rates together since that file. On success it commits `site/data/rates.json` (and the shared reference rates, when the reading
described below changed them) here
and copies `site/` to `chrisudf.github.io/rate-review/` using the `PAGES_DEPLOY_KEY` secret (a
deploy key with write access to that repository only).

When the refresh records lenders moving their variable rates together, its last step opens
an issue in this repository: "Variable rates moved: Westpac (refresh of 2026-12-22)", with
a table of the lenders, the change for each kind of loan and the two refresh days. GitHub
sends a new issue to everyone watching the repository's issues, so to be told, use Watch,
then Custom, then Issues. The same table is in the run's summary on the Actions tab. Under
it the issue lists the entries of the shared reference rate tables that these lenders have
and that were made before the move, one kind of loan a line, with the rate entered and
where it would be if it moved with the lender's variable rates. That list comes from
`node tools/shared-to-check.mjs`, which runs the page's own code over `site/data/`, so the
issue names exactly the entries the page marks "check". Entries only in someone's browser
cannot be listed. The
text comes from `python -m rates.notify NEW.json --previous OLD.json`, which prints nothing
when there is no move the file before did not have, so a second run on a day opens no
second issue. The step is allowed to fail: with issues turned off for the repository the
data is still published, and only the notification is lost. Close an issue once the shared
reference rates have been checked.

Reading the reference rates again. After the rates are fetched the refresh runs
`python -m rates.references site/data/reference-rates.csv --rates site/data/rates.json`,
which fetches the reference rate page of each lender it knows and compares it with the
shared table:

| Read by the refresh | Kept by hand, and why |
| --- | --- |
| ANZ, CommBank, Westpac, St.George, Bank of Melbourne, BankSA, Bendigo Bank, with their product lines | AMP and ING: the page fills in its figures with a script. Macquarie: the rates are a PDF on a path the site's `robots.txt` closes to programs. NAB: the rates are a PDF and the site refuses this program |

A figure is taken from the cell after a label the program knows, in the lender's own words
("Rocket Variable Rate"); the labels and addresses are `SOURCES` in `rates/references.py`.
A line of the table is written only when every figure on it was found, is between 1% and
20% and is within a point of the figure in the table; its `updated` becomes the day of the
run. Anything else leaves the line as it was and goes in the report as "could not be
read", with the reason: the page would not load, a label is gone because the lender
redesigned the page, a figure looks wrong. Nothing is guessed. CommBank's page shows the
current rate beside the one "effective from" a date; the second is read once that date has
come. The program asks each site's `robots.txt` first and fetches nothing it closes, and it
makes two requests a lender each time, under the same name as the data fetch.

A line read with no change keeps its date, except that a date four weeks old is moved to
the day of the run (the figures were read again and are the same), unless the lender moved
its variable rates in the last two weeks: then an unchanged page more likely has not been
updated yet, and the line keeps its "check" flag until the page shows the move or two
weeks have gone by.

The report is in the run's summary on the Actions tab every time and under the issue's
table when an issue is opened. The changed table is committed with the rates (or alone, as
"data: reference rates read again", when the CDR data did not change). The step is allowed
to fail. To see what it would do without changing the file:

```
python -m rates.references site/data/reference-rates.csv --dry-run
```

When a lender redesigns its page, the report names the label that is gone: look at the
page, put the new label in `SOURCES`, and fill in the line by hand in the meantime. For a
lender in the "by hand" column, or one not in the table, edit the CSV as before.

People without a GitHub account can be sent the same message by email. It is off until
these repository secrets are set (Settings, Secrets and variables, Actions):

| Secret | What it is |
|---|---|
| `SMTP_HOST` | the mail server, for example `smtp.gmail.com` |
| `SMTP_PORT` | optional: 587 by default, 465 for TLS from the start |
| `SMTP_USERNAME`, `SMTP_PASSWORD` | the account to send from (an app password, not the account's own) |
| `NOTIFY_FROM` | optional: the sender's address, when it is not the username |
| `NOTIFY_TO` | who to tell, addresses separated by commas |

`python -m rates.mail` sends one email for a refresh that recorded a move, to everyone as a
blind copy, so the readers do not see each other and the list stays out of the repository.
It refuses to sign in over a connection that is not encrypted. With `SMTP_HOST` or
`NOTIFY_TO` missing it says so and sends nothing, which is not a failure. To see the email
without sending it:

```
python -m rates.mail site/data/rates.json --previous OLD.json --dry-run
```

To take someone off the list, edit `NOTIFY_TO`.

To let people join and leave by themselves, use a mailing list. This tool keeps no list of
its own: a static site has nowhere to store one, and a list of addresses is not something
to keep in a public repository. Any service that gives the list a posting address will do,
a Google Group for example:

1. Create the list, let people join it by themselves, and allow the sending account to post.
2. Put the list's posting address in the `NOTIFY_LIST` secret. The email is then addressed
   to the list, and the list sends it on to its members. `NOTIFY_TO` still works beside it,
   for addresses you keep by hand; those get blind copies.
3. Put the links in `site/data/notify.json`, which is public and ships with every link
   empty:

   | Key | What it is |
   |---|---|
   | `subscribe` | the page where anyone joins the list |
   | `unsubscribe` | where a reader leaves it: a page, or `mailto:` an address |
   | `chat` | an invitation to the chat channel |
   | `issues` | this repository's issues page, for people with a GitHub account |

The page then shows, under "Reference rates", "Be told when a lender moves its variable
rates: by email, in the chat channel, on GitHub", with whichever links are filled in. The
email ends with how to leave ("To leave it: ...") and how to join for someone it was passed
on to, and carries `List-Unsubscribe` and `List-Subscribe` headers, which mail programs
show as a button. Links must start with `https://`; anything else is ignored. With no
`unsubscribe` link the email asks the reader to reply, as before.

The news can go to a chat channel as well: a short post, one line a lender ("Westpac: −0.25
on all four kinds of loan (2026-12-15 to 2026-12-22)"), then the lenders whose shared
reference rates to check and a link to the page. Create an incoming webhook for the
channel and put its address in the `CHAT_WEBHOOKS` secret; several addresses, separated by
spaces or new lines, post to several channels. `python -m rates.chat` shapes the post for
the service the address belongs to:

| Address | Service |
|---|---|
| `https://hooks.slack.com/...` | Slack |
| `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...` | WeCom (enterprise WeChat) group robot |
| `https://discord.com/api/webhooks/...` | Discord |
| anything else | sent `{"text": ...}`, which Mattermost, Rocket.Chat and Google Chat take |

Ordinary WeChat groups have no webhook, so they cannot be posted to. A post is kept under
1,800 bytes, the smallest of the services' limits with room to spare: when many lenders
move at once the first ones are listed and the rest counted. Only `https` addresses are
used. A webhook address lets anyone post to the channel, so it is a secret and is never
printed: a failed post names the host only. People join and leave a channel by themselves,
which makes it the simplest way to let a group follow the moves. `--dry-run` prints the
post and sends nothing.

The site is static (`site/`): `compare.mjs` holds the matching and repayment maths with no DOM,
`app.js` the page.

```
python -m http.server 8177 --directory site
```

## Borrower and broker views

Two buttons at the top switch between "I'm a borrower" and "I'm a broker". The broker's view is
the whole tool and the default. The borrower's view is the one-loan check in words meant for the
person paying the loan: no lender panel, reference rate table or client book. What was typed
stays when switching, and the sums are the same. A lender panel or reference rates saved in the
browser are not used in the borrower's view, because they are not visible there; the shared
reference rates are.

The choice is kept in the browser. `?for=borrower` or `?for=broker` in the address overrides it,
so `https://chrisudf.github.io/rate-review/?for=borrower&lang=zh` is a link to send to a borrower
who reads Chinese. It is a view, not a permission: anyone can switch.

In `site/index.html`, `data-for="broker"` marks what a borrower does not see, and
`data-i18n-borrower="..."` is the text they read instead of an element's own.

## Languages

The page is in English and Chinese. The button at the top right ("中文" / "English")
switches between them without reloading: what was typed, the loaded book and the tables
stay, and the notes are written again in the new language. The page starts in Chinese for
a browser set to Chinese and in English for any other. The choice is then kept in the
browser, and `?lang=zh` or `?lang=en` in the address overrides both, for a link to send to
someone.

English is the text written in the code. `t("…")` in `site/i18n.mjs` looks up the Chinese
for it in `site/lang/zh-logic.mjs` (what `compare.mjs` says: notes, labels, messages) and
`site/lang/zh-page.mjs` (the page itself). A text with no translation is shown in English.
`tests/i18n.test.mjs` fails when a text in the code or the page has no translation, when a
translation is left over from a text that has gone, or when one loses a `{value}` or a tag
of its English. To change a wording, edit the Chinese on the right of its line. Static text
in `index.html` is marked `data-i18n` (plain text), `data-i18n-html` (text with tags in it)
or `data-i18n-attr="placeholder"`.

Not translated: lender and product names (they come from the data), the column names and
file names of CSV files, and what the scheduled refresh sends: the issue, the email and the
chat post are in English. A book's notes download in the language on screen.

## Tests

```
python -m unittest discover -s tests -t .
node --test tests/compare.test.mjs tests/i18n.test.mjs
```

## Limits

- Only what lenders publish through the CDR. A few lenders block or time out at fetch time;
  they are listed in the page footer. Interest-rate discounts negotiated for a client are not
  published, which is exactly why the repricing ask is worth making.
- The exclusion rules are name heuristics. Some products open only to members of a group may
  remain, so check eligibility, fees and package costs before acting.
- Fees are picked by name, like the exclusions, and are an estimate: package fees are counted
  even where the package is optional, and valuation and LMI are not counted. Cashbacks are
  checked for channel, loan size and LVR from the bank's wording, and a cashback the lender takes back if the loan leaves early
  is taken off the saving only when an expected stay is entered. A data file built before fees were collected shows switching costs only.
- Break costs are a rule-of-thumb estimate from published fixed rates, not a lender's quote.
  Revert rates are read out of comparison rates, not taken from the client's contract.
- A lender's reference rate is never in the data. The record of lenders moving their variable
  rates together says when to check one, not what it is. The regular reading of the lenders'
  pages covers seven lenders and depends on their pages keeping their wording; a page that
  changes is reported, not read, and AMP, ING, Macquarie and NAB are always kept by hand.
- Not credit assistance or advice.
