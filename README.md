# Rate Review

A demo tool for Australian mortgage brokers: is a client paying more than they need to?

It compares a variable home-loan rate with every rate lenders publish through the
**Consumer Data Right (CDR)**, and shows the saving in dollars.

- **Check one loan**: enter rate, balance, years left, LVR, purpose and repayment type, and
  whether the client needs an offset account. See the
  lowest matching published rates, the best rate at the client's current lender (a repricing
  ask), and the saving per month and year. Each offer also shows the lender's published fees,
  what is left in the first year after fees, and how many months the move takes to pay back.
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
4. `build.py` writes `site/data/rates.json`.

```
python -m rates.build                       # fetch every lender (about 3 minutes)
python -m rates.build --save-raw raw.json   # keep the raw product details too
python -m rates.build --from-raw raw.json   # rebuild offline from a saved dump
```

### Best deal at one lender

On "Check one loan", type a lender (autocomplete knows names, CDR names and shorthand such as
"cba") to see its cheapest variable products and its cheapest fixed rate per term for that loan.
Lenders without usable data are still listed, marked "no rates", so a search explains the gap.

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
`rate` column is read as its fixed rate. While the term runs the loan is not compared with
variable rates, because leaving early has break costs:

- ending within the window (90 days by default): **Fixed rate ends in N days**, listed first,
  soonest first. The target is the variable rate to ask for at rollover: the lender's own best
  published rate, with a cheaper lender named in the note. No saving is stated, because the
  rate the loan would revert to is not published in a comparable way.
- ending later: **Fixed**, with the date.
- already ended: scanned as a variable loan, with a note to check the rate is the current one.

The sample book writes its dates relative to today (`{today+40d}`); a real CSV needs real dates.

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
- **Current fees** are what the client pays each year today (`annual_fee` in the CSV), so
  leaving a packaged loan for a no-fee one counts in the move's favour.

- **Cashback offers** are listed under the lender's fees (hover for the bank's conditions) and
  are left out of the sums unless "Count cashback offers" is ticked. Ticked, the low end of the
  offer comes off the cost of moving. Conditions are free text: loan size tiers, refinance
  only, and often direct or online applications only, which rules out a broker-lodged loan.

A reprice at the current lender has no switching cost and earns no cashback. The book scan still flags on the rate
gap alone; a candidate whose first year is negative after fees gets a note saying so.

### Weekly refresh

`.github/workflows/refresh-rates.yml` runs every Tuesday 06:00 Brisbane time (and on demand
from the Actions tab). It runs the tests, fetches every lender, and runs `python -m rates.check`
against last week's file: fewer than 70% of last week's rows or lenders, or implausible rates,
fails the run and the old data stays online. On success it commits `site/data/rates.json` here
and copies `site/` to `chrisudf.github.io/rate-review/` using the `PAGES_DEPLOY_KEY` secret (a
deploy key with write access to that repository only).

The site is static (`site/`): `compare.mjs` holds the matching and repayment maths with no DOM,
`app.js` the page.

```
python -m http.server 8177 --directory site
```

## Tests

```
python -m unittest discover -s tests -t .
node --test tests/compare.test.mjs
```

## Limits

- Only what lenders publish through the CDR. A few lenders block or time out at fetch time;
  they are listed in the page footer. Interest-rate discounts negotiated for a client are not
  published, which is exactly why the repricing ask is worth making.
- The exclusion rules are name heuristics. Some products open only to members of a group may
  remain, so check eligibility, fees and package costs before acting.
- Fees are picked by name, like the exclusions, and are an estimate: package fees are counted
  even where the package is optional, and valuation and LMI are not counted. Cashbacks are
  not checked for eligibility, and a cashback the lender takes back if the loan leaves early
  is not modelled. A data file built before fees were collected shows switching costs only.
- Fixed loans are tracked by expiry date only: break costs and revert rates are not estimated.
- Not credit assistance or advice.
