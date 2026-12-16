# Lessons

## 1. CDR product data: decide units per record, never per value

- **Symptom**: Woolworths Team Bank's LVR-tiered rates never matched any loan.
- **Cause**: the bank publishes LVR tiers as `1`–`80` (percent), others as `0.7001`–`0.8`
  (fraction). Scaling each bound alone turned `1` into 100%, giving a 100–80 band.
- **Fix**: `_lvr_band` picks one scale for the whole tier (any bound > 1.5 means percent).
- **Lesson**: banks fill the same CDR field in different ways. Before trusting a field,
  count its value shapes across all lenders in a raw dump (`python -m rates.build --save-raw`).
  The same goes for names: `>90 LVR` is a floor, not a cap, and some names contradict the fields.
- Covered by: `test_lvr_tier_scale_decided_per_tier`, `test_above_prefixes_are_floors`,
  `test_name_conflicting_with_fields_drops_row`.

## 2. A new field in rates.json must also count as a change

- **Symptom**: none seen live; found in review of the December patches. A weekly build with new
  fees, cashbacks, moves or held rates would have been thrown away when no rate had moved.
- **Cause**: the workflow's "did anything change?" step compared `rows` only, written when
  `rows` was all the file had. The unit tests do not run the workflow.
- **Fix**: `rates.check.same_data` compares every part in `PUBLISHED`.
- **Lesson**: when the build writes a new part, add it to `PUBLISHED`. Keep logic the workflow
  needs in a tested function, not inline in the YAML. A new test file has to be added to both
  `tests.yml` and `refresh-rates.yml`.
- Covered by: `test_same_data_looks_at_more_than_the_rates`.

## 3. Hiding a control also means checking every text that points at it

- **Symptom**: none seen live; found in review of the borrower's view. A borrower could be told
  to "Check it and enter it again" about a reference rate, with the table to enter it in hidden.
- **Cause**: the browser check looked for words such as "client" in the results of one loan. This
  sentence only shows once a lender's rates have moved after the shared entry was checked.
- **Fix**: the borrower has a sentence of their own there (`forBorrower()` in `referenceWarning`).
- **Lesson**: when a view hides a part, search the source for every text that mentions it, not
  the page as it looks today. A choice that the address can set must also be updated in the
  address when it is changed on the page, or a reload undoes it.
- Covered by: `switching replaces the choice in the address` in `tests/i18n.test.mjs`. The
  sentences themselves are not covered by a test.

## 4. A filter that hides a better answer has to say so

- **Symptom**: with "Offset account needed" ticked, ANZ showed 8.34% as its best variable rate and
  nothing else. It read as wrong data; the data was right.
- **Cause**: ANZ's cheaper product (7.29%) has no offset account, so the filter dropped it without
  a word. And the 8.34% is the price ANZ publishes before any discount.
- **Fix**: `cheaperWithoutOffset` names the hidden product; `listPriceAgainst` marks a rate a point
  or more above the middle of the market.
- **Lesson**: a right number can still mislead. When a filter removes the cheapest match, show what
  it removed. Published rates are not all the same kind: some are list prices.
- Covered by: `cheaperWithoutOffset names the product an offset request hides`,
  `listPriceAgainst marks a rate a point or more above the middle of the market`.
