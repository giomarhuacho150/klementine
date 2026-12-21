import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { WEB3FORMS_ACCESS_KEY, WEB3FORMS_ENDPOINT } from "../../config/appLinks";
import { useI18n } from "../../i18n";
import { SegmentedControl, type SegmentedOption } from "../ui/SegmentedControl";

export type FeedbackCategoryId = "issue" | "suggestion" | "laptop";

interface FeedbackModalProps {
  open: boolean;
  initialCategory: FeedbackCategoryId;
  attachedReport: string | null;
  onClose: () => void;
  onSentNotice: (message: string) => void;
}

function isInTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export function FeedbackModal({
  open,
  initialCategory,
  attachedReport,
  onClose,
  onSentNotice,
}: FeedbackModalProps) {
  const { lang, t } = useI18n();
  const [category, setCategory] = useState<FeedbackCategoryId>(initialCategory);
  const [replyEmail, setReplyEmail] = useState("");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [copiedReport, setCopiedReport] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) return;
    setCategory(initialCategory);
    setError(null);
    setSent(false);
    setCopiedReport(false);
    setMessage(
      initialCategory === "laptop" && attachedReport
        ? t("feedback.laptopDefaultMessage")
        : "",
    );
  }, [attachedReport, initialCategory, open, t]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [onClose, open]);

  if (!open) return null;

  const categoryOptions: SegmentedOption<FeedbackCategoryId>[] = [
    { id: "issue", label: t("feedback.catIssue") },
    { id: "suggestion", label: t("feedback.catSuggestion") },
    { id: "laptop", label: t("feedback.catLaptop") },
  ];

  const categoryPayloadValue = (cat: FeedbackCategoryId): string => {
    if (cat === "issue") return lang === "en" ? "Issue" : "Problema";
    if (cat === "suggestion") return lang === "en" ? "Suggestion" : "Sugerencia";
    return lang === "en" ? "Laptop support" : "Soporte de portátil";
  };

  const handleCopyReport = async () => {
    if (!attachedReport) return;
    const ok = await copyToClipboard(attachedReport);
    if (ok) {
      setCopiedReport(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedReport(false);
        copyTimerRef.current = null;
      }, 2400);
    } else {
      setError(t("feedback.copyErr"));
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;

    const trimmedMsg = message.trim();
    if (trimmedMsg.length < 5) {
      setError(t("feedback.minCharsErr"));
      return;
    }

    const trimmedEmail = replyEmail.trim();
    if (
      trimmedEmail.length > 0 &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)
    ) {
      setError(t("feedback.invalidEmailErr"));
      return;
    }

    setError(null);
    setSubmitting(true);

    const catLabel = categoryPayloadValue(category);
    const diagnostics = attachedReport?.trim() || null;

    const submitViaFetch = async () => {
      const fullMessage = diagnostics
        ? `${trimmedMsg}\n\n--- Hardware report ---\n${diagnostics}`
        : trimmedMsg;
      const res = await fetch(WEB3FORMS_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          access_key: WEB3FORMS_ACCESS_KEY,
          subject: `[Klementine] ${catLabel}`,
          from_name: "Klementine Desktop",
          category: catLabel,
          message: fullMessage,
          botcheck: false,
          ...(trimmedEmail
            ? { email: trimmedEmail, replyto: trimmedEmail }
            : {}),
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        success?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.success) {
        throw new Error(json?.message || t("feedback.sendErr"));
      }
    };

    try {
      if (isInTauri()) {
        try {
          await invoke("submit_feedback", {
            request: {
              accessKey: WEB3FORMS_ACCESS_KEY,
              endpoint: WEB3FORMS_ENDPOINT,
              category: catLabel,
              message: trimmedMsg,
              replyEmail: trimmedEmail || null,
              diagnostics,
              botcheck: false,
              language: lang,
            },
          });
        } catch (err) {
          const errStr = typeof err === "string" ? err : "";
          if (errStr.startsWith("CURL_UNAVAILABLE:")) {
            await submitViaFetch();
          } else {
            throw err;
          }
        }
      } else {
        await submitViaFetch();
      }

      setSent(true);
      onSentNotice(t("feedback.sentToast"));
    } catch (err) {
      const errMsg =
        typeof err === "string"
          ? err
          : err instanceof Error
            ? err.message
            : t("feedback.sendErr");
      setError(errMsg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <div
        aria-hidden="true"
        onMouseDown={(e) => {
          e.stopPropagation();
          onClose();
        }}
        className="km-modal-backdrop !z-50"
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("feedback.ariaLabel")}
        onMouseDown={(e) => e.stopPropagation()}
        className="km-feedback-modal flex flex-col overflow-hidden"
      >
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[var(--km-border-soft)] px-6 py-4">
          <h3 className="m-0 text-[18px] leading-tight font-semibold tracking-[-0.02em] text-[var(--km-text-heading)]">
            {t("feedback.title")}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.close")}
            title={t("settings.closeTitle")}
            className="km-chip matte-press-sm flex h-8.5 w-8.5 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--km-border-soft)] text-[var(--km-text-secondary)] transition-colors hover:text-[var(--km-text-heading)]"
          >
            <svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true">
              <path
                d="M2.75 2.75L10.25 10.25M10.25 2.75L2.75 10.25"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>

        <div className="matte-scroll flex-1 overflow-y-auto px-6 py-5">
          {sent ? (
            <div className="flex flex-col items-center gap-4 py-8 text-center">
              <span className="km-active-pill flex h-12 w-12 items-center justify-center rounded-full">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M5 13l4.5 4.5L19 7.5"
                    stroke="currentColor"
                    strokeWidth="2.1"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
              <div className="flex flex-col gap-1">
                <span className="text-[17px] font-semibold text-[var(--km-text-heading)]">
                  {t("feedback.successTitle")}
                </span>
                <span className="text-[13.5px] text-[var(--km-text-secondary)]">
                  {t("feedback.successDesc")}
                </span>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="km-active-pill matte-press-sm mt-1 cursor-pointer rounded-full px-6 py-2 text-[13.5px] font-semibold"
              >
                {t("common.done")}
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <span className="text-[12.5px] font-medium text-[var(--km-text-secondary)]">
                  {t("feedback.categoryLabel")}
                </span>
                <SegmentedControl
                  size="sm"
                  ariaLabel={t("feedback.categoryAria")}
                  options={categoryOptions}
                  value={category}
                  onChange={setCategory}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="km-feedback-email"
                  className="text-[12.5px] font-medium text-[var(--km-text-secondary)]"
                >
                  {t("feedback.emailLabel")}
                </label>
                <input
                  id="km-feedback-email"
                  type="email"
                  value={replyEmail}
                  onChange={(e) => setReplyEmail(e.target.value)}
                  maxLength={254}
                  placeholder={t("feedback.emailPlaceholder")}
                  className="matte-input w-full rounded-[13px] px-3.5 py-2.5 text-[13.5px]"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="km-feedback-message"
                  className="text-[12.5px] font-medium text-[var(--km-text-secondary)]"
                >
                  {t("feedback.messageLabel")}
                </label>
                <textarea
                  id="km-feedback-message"
                  rows={attachedReport ? 3 : 4}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  maxLength={4000}
                  placeholder={t("feedback.messagePlaceholder")}
                  className="matte-input matte-scroll w-full resize-none rounded-[13px] px-3.5 py-2.5 text-[13.5px] leading-relaxed"
                />
              </div>

              {attachedReport ? (
                <div className="km-subcard flex flex-col gap-2 rounded-[14px] p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-[var(--km-text-heading)]">
                      {t("feedback.reportTitle")}
                    </span>
                    <span className="text-[11.5px] text-[var(--km-accent-text)]">
                      {t("feedback.reportPrivacyNote")}
                    </span>
                  </div>
                  <pre className="km-code-mono matte-scroll m-0 max-h-[150px] overflow-auto rounded-[10px] border border-[var(--km-border-soft)] bg-black/20 p-2.5 text-[11.5px] leading-relaxed whitespace-pre-wrap text-[var(--km-text-secondary)] select-text">
                    {attachedReport}
                  </pre>
                </div>
              ) : null}

              {error ? (
                <div className="rounded-[13px] border border-[var(--km-danger-border)] bg-[var(--km-danger-soft)] px-3.5 py-2.5 text-[13px] text-[var(--km-danger)]">
                  {error}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--km-divider)] pt-3.5">
                {attachedReport ? (
                  <button
                    type="button"
                    onClick={() => void handleCopyReport()}
                    className={`matte-press-sm mr-auto flex h-9.5 cursor-pointer items-center gap-1.5 rounded-full border px-4 text-[13px] font-semibold transition-colors ${
                      copiedReport
                        ? "border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] text-[var(--km-accent-text)]"
                        : "km-chip border-[var(--km-border-soft)] text-[var(--km-text-primary)] hover:border-[var(--km-border-hover)]"
                    }`}
                  >
                    {copiedReport
                      ? t("feedback.copiedText")
                      : t("feedback.copyText")}
                  </button>
                ) : null}

                <button
                  type="button"
                  disabled={submitting}
                  onClick={onClose}
                  className="km-chip matte-press-sm h-9.5 cursor-pointer rounded-full border border-[var(--km-border-soft)] px-4 text-[13px] font-medium text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)] disabled:opacity-50"
                >
                  {t("common.cancel")}
                </button>

                <button
                  type="submit"
                  disabled={submitting || message.trim().length < 5}
                  className="km-active-pill matte-press-sm h-9.5 cursor-pointer rounded-full px-5 text-[13.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {submitting ? t("feedback.sending") : t("feedback.send")}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </>
  );
}
