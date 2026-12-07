Plan
Phase	Work	Output	Gate
0	Safety: git branch, mongodump, baseline test run, confirm tests use a test DB	Baseline report	Approve
1	Read-only audit: code (every place quantity is validated, calculated or stored) and data (Compass aggregations for quantities with more than 2 decimals in sales, returns, purchases, purchase returns, stock movements, stock balances)	Audit report with confirmed bugs separated from improvements	Approve
2	Quantity utility plus pure unit tests: strict 2-decimal validator, a Zod quantitySchema, and legacy-safe arithmetic using scaled integers so old 6-decimal values still work	One utility file and tests	Approve
3	Sales Return fix (the confirmed bug) with regression tests	Service patch and tests	Approve
4	Zod validation across all modules, using the shared schema	Per-module diffs	Approve
5	Mongoose validators on new writes (existing documents must still load, save and cancel)	Schema diffs	Approve
6	Service logic: sales, purchases, purchase returns, adjustments, opening stock, stock movements	Per-module diffs and tests	Approve each module
7	Migration proposal only for legacy data, with risks	Written proposal, no data changes	Your decision
8	Full regression run plus manual Postman and Compass pack	Final report	Done
