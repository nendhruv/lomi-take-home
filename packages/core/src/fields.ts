/**
 * Fields to extract per document type. Mirrors fixtures/expected-fields.json; kept in code so
 * the pure core has no file I/O and every package agrees on one typed definition.
 */
export const FIELD_TYPES = ["string", "date", "money", "number", "percent"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface FieldSpec {
  field: string;
  type: FieldType;
}

export const DOCUMENT_FIELDS = {
  invoice: [
    { field: "invoice_number", type: "string" },
    { field: "issue_date", type: "date" },
    { field: "due_date", type: "date" },
    { field: "vendor_name", type: "string" },
    { field: "total_amount", type: "money" },
  ],
  lease: [
    { field: "tenant_name", type: "string" },
    { field: "monthly_rent", type: "money" },
    { field: "security_deposit", type: "money" },
    { field: "lease_start", type: "date" },
    { field: "term_months", type: "number" },
  ],
  market_report: [
    { field: "report_quarter", type: "string" },
    { field: "market_area", type: "string" },
    { field: "vacancy_rate", type: "percent" },
    { field: "average_rent_1br", type: "money" },
    { field: "year_over_year_rent_growth", type: "percent" },
    { field: "median_household_income", type: "money" },
  ],
} as const satisfies Record<string, readonly FieldSpec[]>;

export type DocumentType = keyof typeof DOCUMENT_FIELDS;
export const DOCUMENT_TYPES = Object.keys(DOCUMENT_FIELDS) as DocumentType[];

export function isDocumentType(value: unknown): value is DocumentType {
  return typeof value === "string" && value in DOCUMENT_FIELDS;
}

export function fieldsFor(type: DocumentType): readonly FieldSpec[] {
  return DOCUMENT_FIELDS[type];
}
