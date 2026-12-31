// Where every receipt goes. Its own file, with no imports, because the CRM's
// build type-checks what scripts/receipt-reminders.ts pulls in, and that build
// refuses the ".ts" imports the reimbursement modules use.
export const RECEIPTS_TO = "receipts@withers-ventures.com";
