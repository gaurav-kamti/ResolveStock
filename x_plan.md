# ResolveStock: Inventory & StockMovement Audit

## Project Context

Project: ResolveStock  
Path: `D:\Nothing\ResolveStock`  
Backend: Node.js, Express 5.3, Mongoose 9.12, MongoDB  
Test framework: Jest 30 + MongoMemoryReplSet  
Branch: `feat/quantity-precision-2-decimals`

This is a MERN inventory and basic accounting application for a general business with a single admin.

The objective is to perform a thorough, evidence-based audit of the inventory system, identify genuine bugs, fix them safely, and add regression tests.

## Important Working Rules

1. Audit the existing implementation before changing code.
2. Do not rewrite modules unnecessarily.
3. Do not refactor unrelated code.
4. Do not change business logic without explaining the reason.
5. Do not modify historical production/database records.
6. Do not use the existing local `resolvestock` database for destructive testing.
7. Use isolated MongoMemoryReplSet integration tests.
8. Preserve existing APIs and document structures unless a confirmed bug requires a change.
9. Check transaction/session handling, rollback behavior, and cancellation safeguards.
10. Do not commit changes automatically.
11. Report findings with file paths, relevant code locations, reproduction steps, and severity.
12. Distinguish confirmed bugs from possible risks and historical data inconsistencies.
13. Work incrementally. Finish one audit area before moving to the next.
14. Do not assume a passing test proves every related workflow is correct.

## Audit Scope

### 1. Stock Quantity Reconciliation

Inspect:
- `server/src/modules/inventory/inventory.service.js`
- Stock model
- StockMovement model
- All services that create stock movements.

Verify:

- Every stock movement has a valid direction.
- Incoming movements increase stock.
- Outgoing movements decrease stock.
- Current stock equals the net movement history.
- Fractional quantities are handled correctly.
- Unit precision rules are respected.
- Negative stock is prevented.
- Zero-stock behavior is correct.
- Duplicate movements cannot occur.
- Failed transactions do not leave partial stock changes.

Reconciliation formula:

`Current stock quantity = Total incoming quantity - Total outgoing quantity`

Test every product in the isolated test database.

### 2. Weighted Average Cost and Inventory Valuation

Inspect how average cost is calculated in `inventory.service.js`.

Verify:

- Opening stock valuation.
- Purchase valuation.
- Additional purchase costs allocation.
- Recoverable GST exclusion.
- Non-recoverable GST inclusion.
- Purchase returns.
- Sales returns.
- Sales cancellation.
- Purchase cancellation.
- Sales-return cancellation.
- Purchase-return cancellation.
- Stock adjustments.

For incoming stock:

`New average cost = (Existing stock value + Incoming inventory value) / New quantity`

For outgoing stock, verify that the inventory value decreases at the correct cost.

Reconstruct transaction history chronologically. Do not calculate average cost using a simple average of all incoming movements.

Investigate any mismatch between:
- Stored quantity
- Stored average cost
- Movement history
- Expected inventory value

Do not assume every historical discrepancy is caused by current code.

### 3. Stock Movement Integrity

Audit all movement types:

- opening
- purchase
- purchase_cancel
- purchase_return
- purchase_return_cancel
- sale
- sales_cancel
- sales_return
- sales_return_cancel
- adjustment_in
- adjustment_out

Verify:
- Correct direction.
- Correct quantity.
- Correct unit cost.
- Correct referenceType.
- Correct referenceId.
- Correct performedBy.
- Correct session usage.
- No duplicate cancellation movement.
- Movement history remains auditable.

Identify any movement types that have inconsistent reference conventions.

### 4. Purchase and Purchase Cancellation Audit

Inspect:

`server/src/modules/purchases/purchase.service.js`

Verify:
- Receiving a purchase.
- Weighted average cost calculation.
- Additional cost allocation.
- Supplier balance updates.
- Purchase cancellation.
- Original purchase movement retrieval.
- Original quantity reconciliation.
- Original inventory cost reversal.
- Prevention of unsafe cancellation after subsequent stock issues.
- Duplicate cancellation prevention.

Important historical finding:

PUR-000012 had an original inventory cost of ₹110 per unit, but its historical cancellation used the current average cost of ₹27,641.12 per unit.

PUR-000013 also had a historical cancellation cost mismatch.

Investigate these as historical data discrepancies. Do not modify their database records.

PUR-000014 is a more recent purchase cancellation test that passed with the correct original cost.

### 5. Purchase Return Audit

Inspect:

`server/src/modules/purchaseReturns/purchaseReturn.service.js`

Verify:
- Return quantity cannot exceed received quantity.
- Correct original purchase cost is used.
- Supplier balance and PartyLedger updates.
- Stock movement creation.
- Return cancellation.
- Original stock cost restoration.
- Duplicate cancellation prevention.
- Subsequent stock movement safeguards.
- Fractional quantity handling.

### 6. Sales Audit

Inspect:

`server/src/modules/sales/`

Verify:
- Completing a sale reduces stock correctly.
- Stock is issued at the current weighted average cost.
- Insufficient stock is rejected.
- Invoice cancellation restores stock at the correct original cost.
- Party balances and PartyLedger entries reconcile.
- Subsequent transactions do not allow unsafe cancellation.

### 7. Sales Return and Cancellation Audit

Inspect:

- `server/src/modules/salesReturns/salesReturn.service.js`
- `server/src/modules/salesReturns/models/salesReturn.model.js`
- `server/tests/integration/salesReturn.test.js`

Important confirmed issue under investigation:

Sales-return cancellation previously did not pass the original `stockUnitCost` to `createStockMovement()`. This could cause cancellation to use the current average cost instead of the original returned inventory cost.

The intended correction is:

- Preserve `stockUnitCost` in each return item.
- Pass `unitCost: item.stockUnitCost` when creating `sales_return_cancel`.
- Make the inventory movement service reverse the original inventory value for this cancellation type.
- Validate the original sales-return movement history before cancellation.
- Prevent cancellation when subsequent outgoing stock activity makes the reversal unsafe.

A regression test has been added for this scenario:

Initial stock: 10 units at ₹80 average cost.

1. Return one unit at ₹80.
2. Purchase one additional unit at ₹200.
3. Average cost becomes ₹90.
4. Cancel the sales return.
5. Expected remaining stock: 11 units.
6. Expected remaining average cost: ₹1,000 / 11.
7. Cancellation movement unitCost must be ₹80.

This test previously passed.

Review the safeguard carefully. The current implementation excludes `sales_return_cancel` from subsequent outgoing movement checks, following the existing purchase cancellation pattern, which excludes `purchase_cancel`.

Do not make the safeguard more permissive without proving the inventory valuation remains correct.

Also test:
- Cancellation after a subsequent sale.
- Cancellation after a subsequent sale and its cancellation.
- Cancellation after an adjustment_out.
- Multiple lines for the same product where supported.
- Missing original stock movement.
- Movement quantity mismatch.
- Insufficient stock.
- Customer credit reversal.
- Receivable restoration.
- PartyLedger reversal.

### 8. Stock Adjustments

Inspect adjustment services and controllers.

Verify:
- Adjustment in increases quantity and value correctly.
- Adjustment out decreases quantity and value correctly.
- Adjustment reasons and references are recorded.
- Negative stock is prevented.
- Invalid quantities are rejected.
- Adjustment movements reconcile with stored stock.

### 9. Unit and Quantity Precision

Inspect:

`server/src/utils/quantity.js`

Verify:
- Decimal precision rules.
- Whole-number units.
- Fractional units.
- Micro-unit arithmetic.
- Addition and subtraction.
- Comparison.
- Legacy quantity compatibility.
- Return quantity validation.
- No floating-point drift.

Existing quantity tests must continue passing.

## Test Requirements

Relevant integration tests:

- `server/tests/integration/inventory.test.js`
- `server/tests/integration/purchase.test.js`
- `server/tests/integration/purchaseReturn.test.js`
- `server/tests/integration/sale.test.js`
- `server/tests/integration/salesReturn.test.js`
- `server/tests/integration/unitQuantity.test.js`

Unit tests:

- `server/tests/unit/quantity.test.js`
- `server/tests/unit/validation.test.js`
- `server/tests/unit/invoiceTemplates.test.js`

Use:

`MONGOMS_VERSION=7.0.14`

On Windows PowerShell, set it for the current session:

`$env:MONGOMS_VERSION="7.0.14"`

Run tests from the project root using:

`npm.cmd --prefix server test -- --runInBand --testTimeout=180000`

Run targeted tests before running the complete suite.

Do not dismiss a failed test as a setup issue without identifying the actual cause.

## Audit Workflow

For every suspected issue:

1. Inspect the relevant model and service.
2. Trace the complete transaction flow.
3. Inspect the corresponding stock movement records in isolated tests.
4. Calculate the expected quantity and inventory value independently.
5. Compare expected results with actual results.
6. Confirm whether the issue is a code bug, historical data discrepancy, or test problem.
7. Make the smallest correct fix.
8. Add a regression test.
9. Run the relevant integration tests.
10. Review the Git diff for unrelated changes.

## Final Deliverables

At the end, provide:

### A. Audit Summary
- Areas audited.
- Areas passed.
- Areas with confirmed bugs.
- Areas requiring further investigation.

### B. Bug Register
For each bug:
- Description.
- Severity.
- Root cause.
- Affected files.
- Fix applied.
- Regression test.

### C. Reconciliation Results
Show:
- Product ID/name.
- Stored stock quantity.
- Movement-derived quantity.
- Difference.
- Stored average cost.
- Expected average cost.
- Stored inventory value.
- Expected inventory value.

### D. Test Results
List:
- Tests executed.
- Tests passed.
- Tests failed.
- Any tests blocked by environment/setup issues.

### E. Git Summary
Show:
- Modified files.
- New files.
- Unrelated changes to remove.
- Suggested commit message.

### F. Completion Assessment
Give an estimated overall audit completion percentage and individual phase percentages, with a brief explanation of the basis.

Do not claim the inventory system is fully audited merely because the existing tests pass. State exactly which workflows and edge cases were verified.

## First Task

Do not modify any files yet.

Start by:
1. Inspecting the repository status and current diff.
2. Understanding the current inventory service and movement models.
3. Reviewing the purchase, purchase-return, sale, sales-return, and adjustment services.
4. Producing an audit plan and identifying the highest-risk areas.
5. Reporting the existing uncommitted sales-return cancellation changes separately.

Wait for approval before making code changes.