# PolicyVibe security matrix

## examples/billing.policy

Tenant identity uses `TenantId`.

### Actions

| Action | Line | Requires | Accepted roles | Tenant-checked parameters | Scoped loads | Audit event | Phases / exception |
| --- | --- | --- | --- | --- | --- | --- | --- |
| refundInvoice | 26 | billing.refund | BillingRefund, Admin | invoice | — | invoice.refund | before, after |
| exportReceipt | 34 | SupportRead | SupportRead, Admin | invoice | — | invoice.receipt | before |
| billingStatus | 39 | public | — | — | — | — | Service status contains no account data |
| lookupReceipt | 43 | receipt.read | SupportRead, Admin | — | Invoice (L44) | receipt.lookup | before |
| archiveContact | 57 | Admin | Admin | customer | — | contact.archive | before, after |

### Classified inventory

| Entity | Boundary | Field | Type | Classification | Line |
| --- | --- | --- | --- | --- | --- |
| Invoice | tenant | id | InvoiceId | @public | 6 |
| Invoice | tenant | tenantId | TenantId | @public | 6 |
| Invoice | tenant | amountCents | number | @public | 7 |
| Invoice | tenant | currency | string | @public | 8 |
| Invoice | tenant | customerEmail | string | @pii | 9 |
| Invoice | tenant | cardToken | string | @secret | 10 |
| Customer | tenant | id | CustomerId | @public | 12 |
| Customer | tenant | tenantId | TenantId | @public | 12 |
| Customer | tenant | email | string | @pii | 13 |
| Customer | tenant | displayId | string | @public | 14 |

### Roles

| Role | Parents | Effective roles and capabilities |
| --- | --- | --- |
| BillingRefund |  | BillingRefund, billing.refund |
| SupportRead |  | SupportRead, receipt.read |
| Admin | BillingRefund, SupportRead | Admin, BillingRefund, billing.refund, SupportRead, receipt.read |

### Sinks

| Sink | Contract | Classifications |
| --- | --- | --- |
| Console.log | rejects | pii, phi, secret |
| Webhook.send | rejects | pii, phi, secret |
| EncryptedVault.write | allows | pii, phi |

### Redactors

| Redactor | Input | Output | Operation |
| --- | --- | --- | --- |
| maskEmail | pii | public | constant mask |

## examples/healthcare.policy

Tenant identity uses `PracticeId`.

### Actions

| Action | Line | Requires | Accepted roles | Tenant-checked parameters | Scoped loads | Audit event | Phases / exception |
| --- | --- | --- | --- | --- | --- | --- | --- |
| viewChart | 27 | chart.read | Clinician, MedicalDirector | chart | — | chart.view | before |
| renewPrescription | 31 | prescription.write | Clinician, MedicalDirector | chart, rx | — | prescription.renew | before, after |
| claimSummary | 38 | Billing | Billing | chart | — | claim.summary | before |

### Classified inventory

| Entity | Boundary | Field | Type | Classification | Line |
| --- | --- | --- | --- | --- | --- |
| PatientChart | tenant | id | PatientChartId | @public | 6 |
| PatientChart | tenant | tenantId | PracticeId | @public | 6 |
| PatientChart | tenant | diagnosis | string | @phi | 7 |
| PatientChart | tenant | patientName | string | @pii | 8 |
| PatientChart | tenant | visitCount | number | @public | 9 |
| Prescription | tenant | id | PrescriptionId | @public | 11 |
| Prescription | tenant | tenantId | PracticeId | @public | 11 |
| Prescription | tenant | medication | string | @phi | 12 |
| Prescription | tenant | dispensingToken | string | @secret | 13 |
| Prescription | tenant | refills | number | @public | 14 |
| Formulary | global | id | FormularyId | @public | 16 |
| Formulary | global | revision | number | @public | 17 |

### Roles

| Role | Parents | Effective roles and capabilities |
| --- | --- | --- |
| Clinician |  | Clinician, chart.read, prescription.write |
| Billing |  | Billing, claim.read |
| MedicalDirector | Clinician | MedicalDirector, Clinician, chart.read, prescription.write |

### Sinks

| Sink | Contract | Classifications |
| --- | --- | --- |
| Console.log | rejects | pii, phi, secret |

### Redactors

| Redactor | Input | Output | Operation |
| --- | --- | --- | --- |
| hideDiagnosis | phi | public | constant mask |
| hideMedication | phi | public | constant mask |
