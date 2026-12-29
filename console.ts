/* Tailwind tokens: prism white + lavender
   colors: {
     prism:    { bg: "#FAF9FF", surface: "#FFFFFF" },
     lavender: { DEFAULT: "#7C5DFA", soft: "#EDE9FE", ink: "#4C1D95" },
   }
   usage: bg-prism-bg, bg-prism-surface, bg-lavender,
          bg-lavender-soft, text-lavender-ink, ring-lavender
*/
export type Status = "LEAK" | "NEEDS_REVIEW" | "BASELINE_NEW" | "CLEAN" | "CREDIT_NOTE" | "SHORT_DELIVERY";
export type ReviewReason = "UNSPECIFIED_PACK_SIZE" | "DIMENSION_MISMATCH";
export type Citation = Readonly<{ file: string; row: number; field: string; value: string }>;
export type AuditRow = Readonly<{
  row_id: string; vendor: string; item: string; invoice_no: string; status: Status;
  reason: ReviewReason | null; qty: number; unit: string;
  billed_rate: number; agreed_rate: number | null; leak_rs: number | null;
  citations: readonly Citation[];
}>;
export type AuditResponse = Readonly<{
  session_id: string; generated_at: string; total_leak_rs: number; rows: readonly AuditRow[];
}>;
export type ReRunPayload = Readonly<{
  session_id: string; row_id: string; issue_note?: string;
  leak_rs?: never; // the client never overrides computed leakage
}>;
export type SessionState = Readonly<{
  phase: "idle" | "uploading" | "ready" | "error";
  data: AuditResponse | null; source: "live" | "fallback" | null; error: string | null;
}>;

export const sampleAudit: AuditResponse = {"session_id":"demo-001","generated_at":"2026-12-29T10:00:00+05:30","total_leak_rs":3296,"rows":[
{"row_id":"r1","vendor":"Sharma Traders","item":"Toor Dal 30kg","invoice_no":"ST/1042","status":"LEAK","reason":null,"qty":40,"unit":"bag","billed_rate":4520,"agreed_rate":4450,"leak_rs":2800,"citations":[{"file":"invoices.csv","row":2,"field":"rate","value":"4520"},{"file":"rates.csv","row":5,"field":"rate","value":"4450"}]},
{"row_id":"r2","vendor":"Gupta Agencies","item":"Glucose Biscuit","invoice_no":"GA/311","status":"NEEDS_REVIEW","reason":"UNSPECIFIED_PACK_SIZE","qty":12,"unit":"carton","billed_rate":960,"agreed_rate":null,"leak_rs":null,"citations":[{"file":"invoices.csv","row":3,"field":"unit","value":"carton"}]},
{"row_id":"r3","vendor":"Patel Oils","item":"Mustard Oil","invoice_no":"PO/88","status":"NEEDS_REVIEW","reason":"DIMENSION_MISMATCH","qty":200,"unit":"litre","billed_rate":142,"agreed_rate":155,"leak_rs":null,"citations":[{"file":"rates.csv","row":7,"field":"unit","value":"kg"}]},
{"row_id":"r4","vendor":"Verma Foods","item":"Poha 25kg","invoice_no":"VF/19","status":"BASELINE_NEW","reason":null,"qty":10,"unit":"bag","billed_rate":1180,"agreed_rate":null,"leak_rs":null,"citations":[{"file":"invoices.csv","row":5,"field":"rate","value":"1180"}]},
{"row_id":"r5","vendor":"Sharma Traders","item":"Sugar 50kg","invoice_no":"ST/1043","status":"CLEAN","reason":null,"qty":20,"unit":"bag","billed_rate":2100,"agreed_rate":2100,"leak_rs":0,"citations":[{"file":"invoices.csv","row":6,"field":"rate","value":"2100"}]},
{"row_id":"r6","vendor":"Gupta Agencies","item":"Tea 1kg","invoice_no":"GA/CN-7","status":"CREDIT_NOTE","reason":null,"qty":-5,"unit":"kg","billed_rate":380,"agreed_rate":380,"leak_rs":0,"citations":[{"file":"invoices.csv","row":7,"field":"qty","value":"-5"}]},
{"row_id":"r7","vendor":"Patel Oils","item":"Salt 1kg","invoice_no":"PO/90","status":"SHORT_DELIVERY","reason":null,"qty":100,"unit":"pkt","billed_rate":62,"agreed_rate":62,"leak_rs":496,"citations":[{"file":"invoices.csv","row":8,"field":"qty","value":"100"},{"file":"grn.csv","row":4,"field":"received_qty","value":"92"}]}
]};


const MAX_BYTES = 5 * 1024 * 1024;

export function guardFile(f: File): string | null {
  if (!/\.(csv|json)$/i.test(f.name)) return "Only .csv or .json files are allowed.";
  if (f.size > MAX_BYTES) return "File must be 5 MB or smaller.";
  return null;
}

export function neutralizeCell(v: string): string {
  if (/^[+-]?\d+(\.\d+)?$/.test(v)) return v; // plain numbers are safe
  return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}

export const toSafeCsv = (rows: readonly (readonly string[])[]): string =>
  rows.map(r => r.map(c => `"${neutralizeCell(c).replace(/"/g, '""')}"`).join(",")).join("\r\n");

export function redactPII(s: string): string {
  return s
    .replace(/\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]\b/gi, "[GSTIN]")
    .replace(/(?<!\d)(?:\+91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g, "[PHONE]")
    .replace(/(?<!\d)\d(?:[\s-]?\d){8,17}(?!\d)/g, "[ACCOUNT]");
}

export type AuditResult = { data: AuditResponse; source: "live" | "fallback"; error: string | null };

export async function postAudit(
  files: readonly File[], initialData: AuditResponse, rerun?: ReRunPayload,
): Promise<AuditResult> {
  try {
    const body = new FormData();
    for (const f of files) {
      const problem = guardFile(f);
      if (problem) throw new Error(problem);
      body.append("files", f);
    }
    if (rerun) {
      const { session_id, row_id, issue_note } = rerun; // allow-list: drops leak_rs
      const note = issue_note === undefined ? undefined : redactPII(issue_note);
      body.append("rerun", JSON.stringify({ session_id, row_id, issue_note: note }));
    }
    const res = await fetch("/audit", { method: "POST", body, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Audit failed (HTTP ${res.status}).`);
    const data = (await res.json()) as AuditResponse;
    if (!Array.isArray(data?.rows)) throw new Error("Audit response was malformed.");
    return { data, source: "live", error: null };
  } catch (e) {
    const error = e instanceof Error ? e.message : "Audit failed.";
    return { data: initialData, source: "fallback", error };
  }
}
