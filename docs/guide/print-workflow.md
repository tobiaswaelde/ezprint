---
title: Print workflow
description: Create print drafts, move them through production and delivery, track payment, and duplicate records.
---

# Print workflow

## Prints page

The `/prints` table shows name, customer, printer, total duration, total cost, workflow status, and payment status.
Select a print name to open its details.

![Prints page showing paid and unpaid examples for every workflow status](/screenshots/prints.jpg)

Use the toolbar to:

- search by print name;
- combine workflow status, outcome, printer, customer, optional series, archive state, and activity dates with
  Query Kit **AND** or **OR** filters;
- choose **New** or press <kbd>Shift</kbd>+<kbd>N</kbd> to create a print.

Activity dates use completion time for completed runs and creation time otherwise. Active prints are selected by
default; remove the archive filter to include both active and archived records. CSV export uses the same search and
filter state while continuing to export completed prints only.

The `/prints/new` route opens the same guided create dialog and normalizes the URL back to `/prints`.

## Create a print

The dialog validates the current section before moving forward:

1. **General:** enter a name, optional customer, and printer. Enable **Multiple plates** to add, name, and reorder
   slicer plates, then choose shared resources or separate resources per plate.
2. **Resources:** select a compatible build plate, at least one hotend with a positive duration, optional other
   components, and one or more filaments. In per-plate mode, complete this data for every plate.
3. **Review:** add an optional note and verify the live cost breakdown before selecting **Save draft**.

Customer, printer, component, filament, series, and spool selectors are searchable within their currently loaded
entries. Existing inventory loading limits still apply.

Changing a printer resets component selections because compatibility may differ. **Back** preserves valid values,
while **Cancel** closes the dialog without creating a print.

![Final create step with live printer, component, filament, electricity, and total costs](/screenshots/new-print-review.jpg)

## Edit a draft

A saved draft remains editable at `/prints/:id`. The detail page exposes all fields in one scrollable form. Changes
automatically refresh the preview after a short delay; **Save draft** persists the recalculated inputs and cost.

![Editable print draft with selected resources and cost breakdown](/screenshots/print-draft.jpg)

The preview contains:

- printer wear for total duration;
- build-plate, hotend, and optional-component wear;
- all filament usage;
- electricity from duration, printer watts, and the current electricity rate;
- the exact unrounded total, formatted for display in the selected currency.

See [Calculation rules](/reference/calculation) for the formula and a reproducible numerical example.

## Update workflow and payment

Every print moves through `DRAFT`, `PRINTING`, `PRINTED`, `SHIPPED`, and `DONE`. Choose the next value in the
**Workflow** card and select **Update status**. The first transition out of Draft requires confirmation. The server
validates the draft, then finalizes its immutable snapshot of inputs, source prices, rates,
electricity price, currency, formula version, category totals, and final total.

The print table provides a colored action for the next workflow step. Multi-plate rows can be expanded to show
each plate, its resources, planned totals, and status. Plates move through Pending, Printing, and Printed or may be
Discarded. The print becomes Printed automatically once every plate is Printed or Discarded; shipping is blocked
until then. Plate statuses lock after shipping and become editable again if the print is corrected to Printed.

Use **Mark as paid** independently of the workflow status. ezPrint stores the server timestamp in `paidAt`; marking
the print as unpaid clears it. This preserves both the yes/no state and the time payment was recorded.

![Done and paid print with its immutable banner and disabled input fields](/screenshots/completed-print.jpg)

Print fields are disabled after leaving Draft. Later inventory or electricity-price changes do not alter the
snapshot. A finalized print cannot return to Draft, but it can move between the other workflow statuses.

![Done print cost breakdown and stored calculation sources](/screenshots/completed-print-sources.jpg)

## Duplicate a print

**Duplicate** is available in every workflow status. It creates a new draft with a `(copy)` suffix,
retains the referenced resources and quantities, and recalculates with the current active inventory, formula, and
settings. Review the new total before advancing it; duplication is the supported way to reuse a finalized record.

Enter the number of identical parts in **Quantity** (1–1,000,000). Enter duration and material for the entire run. The preview and print list distinguish total cost from cost per unit. Duplicates retain the quantity; finalized prints freeze both values.

## Record a result and retry a failed print

After marking a print **Done**, review the **Print outcome** form. Confirm actual duration in seconds and actual grams for every filament; the initial values are planned usage for you to verify. Select **Successful** or **Failed**, supplying a failure reason when needed. Recording freezes the result and displays actual costs beside planned cost and variance. Completed prints without a result remain **Pending outcome** and do not count toward success rate.

Use **Retry print** after a failure to create an editable draft at current inventory prices, with the same quantity and customer. Links connect source and retry in both directions. Ordinary **Duplicate** remains separate. Inactive required inventory must be replaced/reactivated before duplication can succeed. Outcomes and planned calculations are not inherited.

## Sales value and margins

Optionally enter the total **Sales value** for the run in the instance currency. Blank means unknown, and zero is an explicit zero sale. The preview shows planned margin and per-unit values. Leaving Draft freezes the entered value. A successful result shows realized revenue and actual margin; failed runs contribute zero realized revenue and their consumption remains a separate waste cost. Negative margins are supported. Duplication, retry, and repeat orders always clear sales value to prevent double counting.

This is a cost and revenue comparison, not an invoice, tax, receivables, or payment ledger. ezPrint does not split net and gross taxes or infer revenue from its paid flag.
