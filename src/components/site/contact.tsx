"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import Image from "next/image";
import { motion, useScroll, useTransform } from "motion/react";
import {
  COMPANY_MAX,
  EMAIL_MAX,
  ENQUIRY_FIELDS,
  FULL_NAME_MAX,
  PHONE_MAX,
  WEBSITE_MAX,
  validateEnquiry,
  type EnquiryField,
  type FieldErrors,
} from "@/lib/contact";
import { CONTACT } from "@/content/contact";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Pill } from "@/components/ui/pill";
import { useLanding } from "./context";

type SubmissionStatus = "idle" | "sending" | "success" | "error";

interface FormValues {
  fullName: string;
  email: string;
  phone: string;
  company: string;
  website: string;
  hp: string;
}

interface FieldDefinition {
  name: EnquiryField;
  label: string;
  type: "text" | "email" | "tel" | "url";
  autoComplete: string;
  inputMode?: "text" | "email" | "tel" | "url";
  placeholder: string;
  maxLength: number;
  required: boolean;
  /** Shares its row with the submit pill instead of half a row. */
  wide?: boolean;
}

interface ContactApiResponse {
  ok?: boolean;
  message?: string;
  fieldErrors?: Record<string, unknown>;
}

const INITIAL_VALUES: FormValues = {
  fullName: "",
  email: "",
  phone: "",
  company: "",
  website: "",
  hp: "",
};

const FIELD_DEFINITIONS: FieldDefinition[] = [
  {
    name: "fullName",
    label: "Full name",
    type: "text",
    autoComplete: "name",
    inputMode: "text",
    placeholder: "Your name",
    maxLength: FULL_NAME_MAX,
    required: true,
  },
  {
    name: "email",
    label: "Email address",
    type: "email",
    autoComplete: "email",
    inputMode: "email",
    placeholder: "you@company.com",
    maxLength: EMAIL_MAX,
    required: true,
  },
  {
    name: "phone",
    label: "Phone number",
    type: "tel",
    autoComplete: "tel",
    inputMode: "tel",
    placeholder: "+91 98765 43210",
    maxLength: PHONE_MAX,
    required: true,
  },
  {
    name: "company",
    label: "Company name",
    type: "text",
    autoComplete: "organization",
    inputMode: "text",
    placeholder: "Company name",
    maxLength: COMPANY_MAX,
    required: true,
  },
  {
    name: "website",
    label: "Company website",
    type: "url",
    autoComplete: "url",
    inputMode: "url",
    placeholder: "https://yourcompany.com",
    maxLength: WEBSITE_MAX,
    required: false,
    wide: true,
  },
];

const fieldId = (name: EnquiryField) => `contact-${name}`;
const errorId = (name: EnquiryField) => `contact-${name}-error`;
const EXTRACTED_FIELD_NAMES = new Set<string>(ENQUIRY_FIELDS);

// --error (#CF9585) is 2:1 on paper; this deeper cut of it is 5.3:1 for error text.
const ERROR_TEXT = "text-[#9a4636]";

export const Contact: React.FC = () => {
  const { reduced } = useLanding();
  const [values, setValues] = useState<FormValues>(INITIAL_VALUES);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [status, setStatus] = useState<SubmissionStatus>("idle");
  const [serverMessage, setServerMessage] = useState("");
  const inFlightRef = useRef(false);
  const focusTargetRef = useRef<EnquiryField | null>(null);
  const successRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const bandRef = useRef<HTMLDivElement>(null);

  // Outline word: rises 40 px and brightens from 0.2 as the band scrolls in.
  const { scrollYProgress } = useScroll({ target: bandRef, offset: ["start end", "center center"] });
  const wordOpacity = useTransform(scrollYProgress, [0, 1], [0.2, 1]);
  const wordY = useTransform(scrollYProgress, [0, 1], [40, 0]);

  const sending = status === "sending";

  // Activity hides the page without unmounting it: come back to a fresh form, not the thank-you.
  useLayoutEffect(() => () => setStatus((current) => (current === "success" ? "idle" : current)), []);

  useEffect(() => {
    if (status === "success") successRef.current?.focus();
  }, [status]);

  useEffect(() => {
    if (status !== "error") return;
    const target = focusTargetRef.current;
    if (!target) return;
    // Scoped to this form: a hidden Activity copy of the page keeps the same ids.
    const field = formRef.current?.elements.namedItem(target);
    if (!(field instanceof HTMLElement)) return;
    focusTargetRef.current = null;
    field.focus();
  }, [errors, status]);

  const focusFirstInvalid = (nextErrors: FieldErrors) => {
    const firstInvalid = ENQUIRY_FIELDS.find((field) => nextErrors[field]);
    if (firstInvalid) focusTargetRef.current = firstInvalid;
  };

  const updateField = (name: EnquiryField, value: string) => {
    setValues((current) => ({ ...current, [name]: value }));
    setErrors((current) => {
      if (!current[name]) return current;
      return { ...current, [name]: undefined };
    });
    if (status === "error") {
      setStatus("idle");
      setServerMessage("");
    }
  };

  const handleBlur = (name: EnquiryField) => {
    if (!values[name].trim()) return;
    const result = validateEnquiry(values);
    setErrors((current) => ({
      ...current,
      [name]: result.ok ? undefined : result.errors[name],
    }));
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (inFlightRef.current) return;

    const validation = validateEnquiry(values);
    if (!validation.ok) {
      setErrors(validation.errors);
      setServerMessage("Please check the highlighted fields.");
      setStatus("error");
      focusFirstInvalid(validation.errors);
      return;
    }

    inFlightRef.current = true;
    setErrors({});
    setServerMessage("");
    setStatus("sending");

    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 20_000);

    try {
      const response = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
        signal: controller.signal,
      });

      let payload: ContactApiResponse | null = null;
      try {
        payload = (await response.json()) as ContactApiResponse;
      } catch {
        payload = null;
      }

      if (!response.ok || payload?.ok !== true) {
        const nextErrors: FieldErrors = {};
        if (payload?.fieldErrors && typeof payload.fieldErrors === "object") {
          for (const [field, message] of Object.entries(payload.fieldErrors)) {
            if (EXTRACTED_FIELD_NAMES.has(field) && typeof message === "string") {
              nextErrors[field as EnquiryField] = message;
            }
          }
        }

        if (Object.keys(nextErrors).length > 0) {
          setErrors(nextErrors);
          focusFirstInvalid(nextErrors);
        }
        setServerMessage(
          typeof payload?.message === "string" && payload.message.trim()
            ? payload.message
            : "We couldn't send your enquiry right now. Please try again.",
        );
        setStatus("error");
        return;
      }

      // Cleared so the form is empty if it is shown again (see the Activity reset above).
      setValues(INITIAL_VALUES);
      setStatus("success");
    } catch (error) {
      setServerMessage(
        error instanceof DOMException && error.name === "AbortError"
          ? "The request timed out. Please try again."
          : "We couldn't send your enquiry. Please check your connection and try again.",
      );
      setStatus("error");
    } finally {
      window.clearTimeout(timeout);
      inFlightRef.current = false;
    }
  };

  return (
    <section id="contact" aria-labelledby="contact-section-heading" className="relative font-body">
      {/* Top band: giant outline word over the dimmed cantilever still. */}
      <div
        ref={bandRef}
        data-tone="dark"
        className="relative isolate flex h-[82svh] min-h-[520px] flex-col overflow-hidden bg-ink text-paper desk:h-svh desk:min-h-[640px]"
      >
        <Image
          src={CONTACT.image.src}
          alt={CONTACT.image.alt}
          fill
          sizes="100vw"
          // A dimmed backdrop upscaled about 2.5x on wide screens: bilinear is enough, and cheaper to raster than bicubic.
          className="-z-10 object-cover [image-rendering:-webkit-optimize-contrast]"
        />
        {/* Dimmed by an overlay, not a CSS filter: a filtered image re-runs its filter graph on every raster. */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 bg-black/55" />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_center,transparent_35%,rgba(11,16,13,0.55)_100%)]"
        />

        <Eyebrow className="px-[var(--gutter)] pt-[calc(var(--section-pad)+24px)] text-paper/80">{CONTACT.eyebrow}</Eyebrow>

        <motion.div
          style={{ y: reduced ? 0 : wordY }}
          className="flex flex-1 flex-col items-center justify-center px-[var(--gutter)] pb-[var(--section-pad)] text-center will-change-transform"
        >
          <motion.p
            aria-hidden="true"
            style={{ opacity: reduced ? 1 : wordOpacity }}
            className="select-none font-cormorant text-[28vw] font-semibold leading-[0.9] tracking-[-0.01em] text-transparent [-webkit-text-stroke:1.5px_var(--color-signal)] will-change-[opacity] desk:text-[16vw]"
          >
            {CONTACT.word}
          </motion.p>
          <p className="mt-[clamp(16px,3svh,32px)] font-display text-[11px] font-medium uppercase tracking-[0.32em] text-sand">
            {CONTACT.caption}
          </p>
        </motion.div>

      </div>

      {/* Form band: poster heading left, pill form right, on paper. */}
      <div
        data-tone="light"
        className="bg-paper px-[var(--gutter)] py-[var(--section-pad)] text-ink selection:bg-forest selection:text-paper"
      >
        {/* Side by side only from 1200 px: below that the 2/6 submit column is too narrow for the pill. */}
        <div className="mx-auto grid max-w-page gap-y-12 min-[1200px]:grid-cols-12 min-[1200px]:items-end min-[1200px]:gap-x-6">
          <div className="min-[1200px]:col-span-5">
            <h2
              id="contact-section-heading"
              className="font-anton text-[clamp(40px,4.4vw,80px)] font-normal uppercase leading-[0.9] text-ink"
            >
              {CONTACT.heading}
            </h2>
            <p className="mt-5 max-w-[34ch] text-pretty text-[16px] leading-[1.55] text-stone desk:text-[18px]">{CONTACT.body}</p>
          </div>

          <div className="min-[1200px]:col-span-7 min-[1200px]:col-start-6">
            {status === "success" ? (
              // min-h = idle form height (3 rows of 68 px + 2 gaps of 20) so the bottom-aligned heading does not jump.
              <div
                id="contact-success"
                ref={successRef}
                role="status"
                aria-live="polite"
                tabIndex={-1}
                className="flex min-h-[244px] flex-col justify-end border-t border-line-l pt-8 focus:outline-none"
              >
                <Eyebrow tone="light" className="text-forest">
                  Demo requested
                </Eyebrow>
                <p className="mt-4 max-w-[26ch] font-cormorant text-[clamp(28px,2.6vw,40px)] font-medium leading-[1.08] text-ink">
                  {CONTACT.success}
                </p>
              </div>
            ) : (
              <form
                ref={formRef}
                id="contact-form"
                aria-labelledby="contact-section-heading"
                noValidate
                aria-busy={sending}
                onSubmit={handleSubmit}
                className="relative"
              >
                <div aria-hidden="true" className="absolute -left-[9999px] top-auto h-px w-px overflow-hidden">
                  <label htmlFor="contact-hp">Leave this field empty</label>
                  <input
                    id="contact-hp"
                    name="hp"
                    type="text"
                    tabIndex={-1}
                    autoComplete="off"
                    value={values.hp}
                    onChange={(event) => setValues((current) => ({ ...current, hp: event.target.value }))}
                  />
                </div>

                <div className="grid grid-cols-1 gap-x-3 gap-y-5 sm:grid-cols-6">
                  {FIELD_DEFINITIONS.map((field) => {
                    const error = errors[field.name];
                    return (
                      <div key={field.name} className={field.wide ? "sm:col-span-4" : "sm:col-span-3"}>
                        <label
                          htmlFor={fieldId(field.name)}
                          className="mb-2 flex h-3 items-center gap-1 pl-5 font-display text-[11px] font-semibold uppercase leading-none tracking-[0.16em] text-ink/70"
                        >
                          {field.label}
                          {field.required ? (
                            <>
                              <span className={error ? ERROR_TEXT : "text-ink/70"} aria-hidden="true">
                                *
                              </span>
                              <span className="sr-only">(required)</span>
                            </>
                          ) : (
                            <span className="font-medium text-stone">(optional)</span>
                          )}
                        </label>
                        <input
                          id={fieldId(field.name)}
                          name={field.name}
                          type={field.type}
                          autoComplete={field.autoComplete}
                          inputMode={field.inputMode}
                          required={field.required}
                          maxLength={field.maxLength}
                          value={values[field.name]}
                          onChange={(event) => updateField(field.name, event.target.value)}
                          onBlur={() => handleBlur(field.name)}
                          disabled={sending}
                          aria-invalid={Boolean(error)}
                          aria-describedby={error ? errorId(field.name) : undefined}
                          placeholder={field.placeholder}
                          // 16 px on touch: iOS Safari zooms the page into any input below 16 px.
                          // Idle edge ink/50: 3.5:1 on paper, the 3:1 a field boundary needs (WCAG 1.4.11).
                          className={`h-12 w-full rounded-full border bg-white/55 px-5 font-body text-[15px] text-ink shadow-[inset_0_1px_2px_rgba(11,16,13,0.07)] transition-[border-color,background-color,box-shadow] duration-200 ease-quart placeholder:text-stone focus:bg-white/80 focus:outline-hidden focus:ring-2 disabled:cursor-wait disabled:opacity-55 pointer-coarse:h-12 pointer-coarse:text-[16px] ${
                            error
                              ? "border-[#9a4636]/60 focus:border-[#9a4636] focus:ring-[#9a4636]"
                              : "border-ink/50 hover:border-ink/70 focus:border-forest focus:ring-forest"
                          }`}
                        />
                        {error && (
                          <p id={errorId(field.name)} className={`mt-1.5 pl-5 text-[12px] leading-relaxed ${ERROR_TEXT}`}>
                            {error}
                          </p>
                        )}
                      </div>
                    );
                  })}

                  <div className="pt-1 sm:col-span-2 sm:pt-5">
                    <Pill
                      type="submit"
                      tone="light"
                      disabled={sending}
                      aria-busy={sending}
                      className="h-12! w-full justify-between disabled:cursor-wait disabled:opacity-60"
                    >
                      {sending ? CONTACT.sending : CONTACT.submit}
                    </Pill>
                  </div>
                </div>

                {status === "error" && serverMessage && (
                  <div role="alert" className="mt-6 rounded-r-[10px] border-l-2 border-error bg-error/10 px-4 py-3">
                    <p className={`text-[13px] leading-relaxed ${ERROR_TEXT}`}>{serverMessage}</p>
                  </div>
                )}

                <p className="sr-only" role="status" aria-live="polite">
                  {sending ? "Sending your enquiry." : ""}
                </p>
              </form>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
