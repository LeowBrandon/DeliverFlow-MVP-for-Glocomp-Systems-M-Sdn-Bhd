# Own-fleet Subang rate card

The supplied Local Transporter Rate (3).xlsx and client clarifications define this own-fleet planning estimate. Currency is RM, effective 4 November 2026. A trip includes one vehicle and one driver. Klang Valley maps to Selangor, Kuala Lumpur, Putrajaya and Cyberjaya. All 11 destination rows and the 1, 3 and 7.5 tonne columns are seeded by migration 038.

Each address after the first adds RM100. Each attendant adds RM100 per person per trip. The client confirmed 6% SST on the subtotal. The server calculates with integer cents and rounds SST half-up to cents. Example, Johor with a 3-tonne vehicle, one extra address and one attendant is RM1,950 subtotal plus RM117 SST, total RM2,067.

Management/Admin maintain the card in Delivery pricing. Edits require the current card version and create an audit record. Logistics can read rates and calculate an estimate inside an Internal allocation. The server resolves the destination from the stored request region. It validates the card's active status and effective date using today's Malaysia date. A stale rate version requires a reload. Unmapped destinations fail explicitly.

Saving an allocation stores the complete estimate breakdown, input counts, source, effective date and rate version inside the allocation history. Confirming uses that saved estimate. Future card changes do not rewrite it. Removing the estimate selection from a later draft save removes it from the new draft and retains its earlier audit history.

This is a vehicle-trip planning estimate. The existing submission estimate and original approval requirements retain their separate meaning. Actual billed costs remain entered through Actual costs. Shared trips can contain multiple DOs, so Logistics must estimate a trip once and allocate any actual trip charge appropriately. No per-DO sum of these reference estimates is presented.

Vehicle pricing class is selected explicitly. The configured vehicle's confirmed load limit remains the booking limit. No capacity is inferred from the tonne price label. Unlisted equipment, outskirts, dimensional/packaging adjustments and other extras need separate confirmation. The supplied table notes that final charges depend on final shipment information.

## UAT

1. Apply migration 038 to the intended UAT database and open Delivery pricing as Management.
2. Check the 11 destinations against the workbook, including all three vehicle classes and Klang Valley mappings.
3. As Logistics, open a Johor Internal allocation, enable the Subang estimate and select 3 tonnes, one additional address and one attendant. Preview RM2,067.
4. Save and confirm after normal request approvals, then view the saved breakdown under the confirmed allocation.
5. As Management, change a rate. Verify that old allocation history retains its original estimate while new previews require the latest card version.
6. Verify that Sales/Driver cannot read or edit rates, Logistics cannot update the rate card and an unmapped destination displays a validation message.
