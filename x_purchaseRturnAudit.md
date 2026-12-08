# ResolveStock: Purchase Return Audit (Phase 2)

## Project
Path: `D:\Nothing\ResolveStock`

Branch: `feat/quantity-precision-2-decimals`

Stack: Express 5.3, Mongoose 9.12, MongoDB, Jest, MongoMemoryReplSet.

## Objective

Perform a thorough audit of the Purchase Return module, including stock valuation, quantity handling, supplier balances, PartyLedger entries, cancellation, transaction safety, and historical movement integrity.

The previous Inventory & StockMovement audit established:
- Stock quantity reconciliation passed for all 3 existing products.
- Party and PartyLedger reconciliation passed for all 5 audited parties.
- Full Jest suite passed: 11 suites, 185 tests.
- Purchase cancellation and sales-return valuation fixes were tested.

The current task is specifically the Purchase Return module.

## Strict Rules

1. Start with read-only inspection.
2. Do not edit any files without approval.
3. Do not delete or rename files.
4. Do not modify historical MongoDB records.
5. Do not run destructive tests against the local `resolvestock` database.
6. Use isolated MongoMemoryReplSet integration tests.
7. Do not refactor unrelated code.
8. Do not assume a missing safeguard is a bug without tracing the complete transaction.
9. Report confirmed bugs separately from potential risks and intentional behavior.
10. Do not commit changes.

## Files to Inspect

Primary:
- `server/src/modules/purchaseReturns/purchaseReturn.service.js`
- `server/src/modules/purchaseReturns/models/purchaseReturn.model.js`
- `server/src/modules/purchaseReturns/purchaseReturn.validation.js`
- `server/tests/integration/purchaseReturn.test.js`

Related:
- `server/src/modules/purchases/purchase.service.js`
- `server/src/modules/inventory/inventory.service.js`
- `server/src/modules/inventory/models/stockMovement.model.js`
- `server/src/modules/inventory/models/stock.model.js`
- `server/src/modules/parties/party.service.js`
- `server/src/modules/parties/partyLedger.service.js`
- `server/src/utils/quantity.js`

## Audit Checklist

### 1. Purchase Return Creation

Verify:
- Only received/completed purchases can be returned.
- Cancelled or draft purchases cannot be returned.
- Return quantity cannot exceed the original received quantity.
- Multiple partial returns are handled correctly.
- Multiple return lines for the same product are handled correctly.
- Product and purchase item references are validated.
- Invalid or deleted products are handled safely.
- Unit precision validation is correct.
- Duplicate submissions cannot create duplicate returns.

### 2. Stock Deduction and Costing

Verify:
- Returned stock is deducted correctly.
- Stock movement type is `purchase_return`.
- Direction is `out`.
- Movement quantity is correct.
- Movement unitCost represents the actual cost removed from inventory.
- Weighted average cost is handled correctly.
- Stock cannot become negative.
- Fractional quantities are handled correctly.
- The return document stores the necessary cost snapshot for cancellation.

Important: A purchase return normally removes stock at its current weighted average cost, not necessarily the original supplier purchase price. Verify the actual implementation and accounting convention before recommending a change.

### 3. Supplier Balance and PartyLedger

Verify:
- Purchase return reduces supplier payable correctly.
- Ledger entries have the correct reference.
- Return posting and cancellation are balanced.
- Supplier opening balances remain unaffected.
- On-account payments and advances are handled correctly.
- A return cannot incorrectly reverse an already allocated or settled balance.
- Stored party balance reconciles with ledger entries.

### 4. Purchase Return Cancellation

Inspect `cancelPurchaseReturn()` in detail.

Verify:
- Only posted returns can be cancelled.
- Duplicate cancellation is prevented.
- Stock is restored correctly.
- Restored stock uses the correct saved `stockUnitCost`.
- Average cost is recalculated correctly.
- Movement type is `purchase_return_cancel`.
- Direction is `in`.
- Reference fields are consistent.
- Supplier balance is restored correctly.
- PartyLedger reversal is correct.
- All updates happen within one MongoDB transaction.

### 5. Subsequent Stock Movements

Investigate whether cancelling a purchase return after subsequent stock activity can corrupt inventory valuation.

Test or analyze:
- Subsequent sale.
- Subsequent sale followed by sale cancellation.
- Subsequent stock adjustment out.
- Subsequent purchase.
- Multiple returns for the same purchase.
- Another purchase return involving the same product.

Determine whether cancellation should be blocked in any of these situations.

Do not automatically copy purchase cancellation safeguards. Trace the accounting and inventory consequences first.

### 6. Transaction Safety

Verify:
- Session propagation to every database operation.
- Atomicity between PurchaseReturn, Stock, StockMovement, Party and PartyLedger.
- Rollback after failures at different stages.
- Sequential duplicate cancellation.
- Concurrent cancellation requests.
- Concurrent return creation against the same purchase item.
- No duplicate movement or ledger entries after retries.

### 7. Historical Data Reconciliation

Inspect available test data and relevant historical movements without modifying records.

Identify:
- Missing movements.
- Quantity mismatches.
- Incorrect unit costs.
- Duplicate movements.
- Returns without corresponding purchases.
- Cancellation movements without original returns.

Clearly distinguish historical inconsistencies from current code bugs.

## Testing Requirements

Inspect existing tests before adding anything.

Use targeted integration tests first:

```powershell
$env:MONGOMS_VERSION="7.0.14"
npm.cmd --prefix server test -- --runInBand --testTimeout=180000 tests/integration/purchaseReturn.test.js
```

If additional tests are needed, propose exact scenarios and expected values before implementing them.

## Required Initial Output

Do not modify files yet.

Return:

1. Repository status and existing uncommitted changes.
2. Purchase Return service architecture and transaction flow.
3. Purchase Return model and validation review.
4. Stock movement and cost calculation explanation.
5. Supplier balance and PartyLedger explanation.
6. Cancellation safeguard analysis.
7. Existing test coverage.
8. Missing test scenarios.
9. Confirmed bugs.
10. Potential risks and intentional design decisions.
11. Recommended minimal fixes, if any.

For every finding, provide:
- File path.
- Relevant function or line.
- Current behavior.
- Expected behavior.
- Evidence.
- Severity.

Wait for approval before modifying any code.