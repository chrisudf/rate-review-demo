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
