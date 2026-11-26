// Parsed text of fixtures/documents/invoice-001{,.v2}.pdf (as a PDF text extractor emits it).
export const INVOICE_V1 = `MERIDIAN OFFICE SUPPLIES LLC
482 Commerce Way, Suite 210
Eastport, CA 94702
INVOICE
Invoice Number: INV-2025-0847
Issue Date: 2025-09-14
Due Date: 2025-10-14
Payment Terms: Net 30
Bill To:
Lomi Labs Inc.
900 Mission Street, Floor 5
San Francisco, CA 94103
Description Qty Unit Price Amount
----------------------------------------------------------------------
Standing desk, model SD-400 4 $589.00 $2,356.00
Ergonomic chair, model EC-220 4 $412.50 $1,650.00
Monitor arm, dual, model MA-2 6 $89.00 $534.00
Delivery and assembly 1 $275.00 $275.00
----------------------------------------------------------------------
 Subtotal: $4,815.00
 Sales Tax (8.625%): $415.29
 Total Due: $5,230.29
Please reference the invoice number on all payments.
Payments by ACH to the account on file. A late fee of 1.5% per month
applies to balances outstanding past the due date.`;

export const INVOICE_V2 = `MERIDIAN OFFICE SUPPLIES LLC
482 Commerce Way, Suite 210
Eastport, CA 94702
INVOICE (REVISED)
Invoice Number: INV-2025-0847
Issue Date: 2025-09-14
Due Date: 2025-11-13
Payment Terms: Net 60
Bill To:
Lomi Labs Inc.
900 Mission Street, Floor 5
San Francisco, CA 94103
Description Qty Unit Price Amount
----------------------------------------------------------------------
Standing desk, model SD-400 4 $589.00 $2,356.00
Ergonomic chair, model EC-220 6 $412.50 $2,475.00
Monitor arm, dual, model MA-2 6 $89.00 $534.00
Delivery and assembly 1 $275.00 $275.00
----------------------------------------------------------------------
 Subtotal: $5,640.00
 Sales Tax (8.625%): $486.45
 Total Due: $6,126.45
This revised invoice supersedes the version issued on 2025-09-14 and
reflects two additional ergonomic chairs and updated payment terms.
Please reference the invoice number on all payments.
Payments by ACH to the account on file. A late fee of 1.5% per month
applies to balances outstanding past the due date.`;

export const llmInvoiceV1 = {
  fields: [
    { field: "invoice_number", value: "INV-2025-0847", evidence: "Invoice Number: INV-2025-0847", gap_reason: null },
    { field: "issue_date", value: "2025-09-14", evidence: "Issue Date: 2025-09-14", gap_reason: null },
    { field: "due_date", value: "2025-10-14", evidence: "Due Date: 2025-10-14", gap_reason: null },
    { field: "vendor_name", value: "Meridian Office Supplies LLC", evidence: "MERIDIAN OFFICE SUPPLIES LLC", gap_reason: null },
    { field: "total_amount", value: "5230.29", evidence: "Total Due: $5,230.29", gap_reason: null },
  ],
};

export const llmInvoiceV2 = {
  fields: [
    { field: "invoice_number", value: "INV-2025-0847", evidence: "Invoice Number: INV-2025-0847", gap_reason: null },
    { field: "issue_date", value: "2025-09-14", evidence: "Issue Date: 2025-09-14", gap_reason: null },
    { field: "due_date", value: "2025-11-13", evidence: "Due Date: 2025-11-13", gap_reason: null },
    { field: "vendor_name", value: "Meridian Office Supplies LLC", evidence: "MERIDIAN OFFICE SUPPLIES LLC", gap_reason: null },
    // Different quote than v1 on purpose — carry-over must not depend on the model quoting identically.
    { field: "total_amount", value: "6126.45", evidence: "Total Due: $6,126.45", gap_reason: null },
  ],
};
