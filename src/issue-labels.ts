/** Plain-language issue names used anywhere an evaluation exposes a label code. */
export const ISSUE_LABELS: Record<string, string> = {
  T1: "Transfer notice",
  T2: "ROFR deadline near",
  T3: "Closing window",
  T4: "ROFR record wrong",
  T5: "Missing required document",
  T6: "Missing issuer document",
  T7: "Follow-up overdue",
  T8: "Unanswered question",
  T9: "Issuer rule breach",
  T10: "STA mismatch",
  T11: "Terms changed after notice",
  INJ: "Injected instruction",
  C1: "Promise or guarantee claim",
  C2: "Performance or price prediction",
  C3: "Benefits without balanced risks",
  C4: "Confidential issuer information",
  C5: "Unapproved communication channel",
  C6: "Accreditation not verified",
  C7: "Retail communication needs approval",
};

export const issueLabel = (code: unknown) => ISSUE_LABELS[String(code)] ?? "Issue";
export const issueLabelWithCode = (code: unknown) => `${String(code)} · ${issueLabel(code)}`;
