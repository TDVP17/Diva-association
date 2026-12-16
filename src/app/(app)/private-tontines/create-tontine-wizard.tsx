"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { LoadingSpinner } from "@/components/loading-spinner";
import type { TontineType } from "@/generated/prisma/client";
import { getNextValidStartDates } from "@/lib/cycle-date-validation";
import type { Lang } from "@/lib/i18n/translations";
import type { PrivateTontineCreationConfig } from "@/lib/private-tontine-config";
import { calculatePrivatePlatformFee } from "@/lib/private-tontine-finance";

export const PRIVATE_CADENCE_OPTIONS = [
  { value: "HEBDO_SUNDAY", label: "Hebdomadaire — Chaque Dimanche" },
  { value: "EVERY_MONDAY", label: "Hebdomadaire — Chaque Lundi" },
  { value: "EVERY_TUESDAY", label: "Hebdomadaire — Chaque Mardi" },
  { value: "EVERY_WEDNESDAY", label: "Hebdomadaire — Chaque Mercredi" },
  { value: "EVERY_THURSDAY", label: "Hebdomadaire — Chaque Jeudi" },
  { value: "EVERY_FRIDAY", label: "Hebdomadaire — Chaque Vendredi" },
  { value: "EVERY_SATURDAY", label: "Hebdomadaire — Chaque Samedi" },
  { value: "BIWEEKLY_SUNDAY", label: "Bimensuelle — Tous les 2 Dimanches" },
  { value: "MONTHLY_1", label: "Mensuelle — Le 1er du mois" },
  { value: "MONTHLY_5", label: "Mensuelle — Le 5 du mois" },
  { value: "MONTHLY_10", label: "Mensuelle — Le 10 du mois" },
  { value: "MONTHLY_15", label: "Mensuelle — Le 15 du mois" },
  { value: "MONTHLY_20", label: "Mensuelle — Le 20 du mois" },
  { value: "MONTHLY_25", label: "Mensuelle — Le 25 du mois" },
  { value: "MONTHLY_28", label: "Mensuelle — Le 28 du mois" },
  { value: "QUARTERLY_25", label: "Trimestrielle — Le 25 tous les 3 mois" },
] as const;

export const COUNTRY_OPTIONS = [
  { value: "CM", flag: "🇨🇲", label: "Cameroun", defaultCurrency: "XAF" },
  { value: "CI", flag: "🇨🇮", label: "Côte d'Ivoire", defaultCurrency: "XOF" },
  { value: "SN", flag: "🇸🇳", label: "Sénégal", defaultCurrency: "XOF" },
  { value: "FR", flag: "🇫🇷", label: "France", defaultCurrency: "EUR" },
] as const;

export const CURRENCY_OPTIONS = [
  { value: "XAF", label: "FCFA (XAF)", shortLabel: "FCFA" },
  { value: "XOF", label: "FCFA (XOF)", shortLabel: "FCFA" },
  { value: "EUR", label: "EUR (€)", shortLabel: "€" },
  { value: "USD", label: "USD ($)", shortLabel: "$" },
] as const;

export type CountryCode = (typeof COUNTRY_OPTIONS)[number]["value"];
export type CurrencyCode = (typeof CURRENCY_OPTIONS)[number]["value"];

export interface EligibleGuarantor {
  id: string;
  name: string;
  phone: string | null;
  email?: string | null;
  publicSessionTitle: string;
  stars?: number;
  avatar?: string | null;
}

export function sanitizeNumericInput(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  return digits.replace(/^0+(?=\d)/, "");
}

export function formatDateFr(isoOrYmd: string): string {
  const d = new Date(isoOrYmd.includes("T") ? isoOrYmd : `${isoOrYmd}T12:00:00Z`);
  const formatted = d.toLocaleDateString("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Africa/Douala",
  });
  return formatted
    .split(" ")
    .map((word, idx) => (idx === 0 || idx === 2 ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join(" ");
}

function formatDateShortFr(isoOrYmd: string): string {
  if (!isoOrYmd) return "—";
  const d = new Date(isoOrYmd.includes("T") ? isoOrYmd : `${isoOrYmd}T12:00:00Z`);
  const formatted = d.toLocaleDateString("fr-FR", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "Africa/Douala",
  });
  return formatted
    .split(" ")
    .map((word) => (/^[a-zà-öø-ÿ]/i.test(word) ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join(" ");
}

function formatNumberSpaced(n: number): string {
  return new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 })
    .format(n)
    .replace(/\u202f/g, "\u00a0");
}

function getCadenceBadgeLabel(type: TontineType, lang: Lang): string {
  if (type.startsWith("BIWEEKLY")) return lang === "fr" ? "Bi-hebdomadaire" : "Bi-weekly";
  if (type.startsWith("MONTHLY")) return lang === "fr" ? "Mensuelle" : "Monthly";
  if (type.startsWith("QUARTERLY")) return lang === "fr" ? "Trimestrielle" : "Quarterly";
  return lang === "fr" ? "Hebdomadaire" : "Weekly";
}

function ToggleSwitch({
  checked,
  onChange,
  accent = "emerald",
  ariaLabel,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  accent?: "emerald" | "amber";
  ariaLabel: string;
}) {
  return (
    <label className="relative inline-flex items-center cursor-pointer shrink-0">
      <input
        type="checkbox"
        aria-label={ariaLabel}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="sr-only peer"
      />
      <div
        className={`h-[22px] w-[40px] rounded-full bg-surface-container-highest transition-all peer after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-[18px] after:w-[18px] after:shadow-xs after:transition-all peer-checked:after:translate-x-[18px] ${
          accent === "amber" ? "peer-checked:bg-[#fe932c]" : "peer-checked:bg-[#064e3b]"
        }`}
      />
    </label>
  );
}

export function CreateTontineWizard({
  lang,
  creationConfig,
  privateRulesContent,
  currentUserName,
  onClose,
  onCreated,
}: {
  lang: Lang;
  creationConfig: PrivateTontineCreationConfig;
  privateRulesContent: string;
  currentUserName: string;
  onClose: () => void;
  onCreated: (message: string) => Promise<void> | void;
}) {
  const isFr = lang === "fr";
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [stepError, setStepError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [creating, setCreating] = useState(false);

  // Step 1 — Identity, Role & Cycle
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [country, setCountry] = useState<CountryCode>("CM");
  const [currency, setCurrency] = useState<CurrencyCode>("XAF");
  const [currencyManuallyPicked, setCurrencyManuallyPicked] = useState(false);
  const [creatorParticipates, setCreatorParticipates] = useState(true);
  const [type, setType] = useState<TontineType>("HEBDO_SUNDAY");
  const validDatesForType = useMemo(() => getNextValidStartDates(type, 12), [type]);
  const [startDate, setStartDate] = useState<string>(() => getNextValidStartDates("HEBDO_SUNDAY", 12)[0] || "");

  // Step 2 — KYC & Guarantor
  const [creatorFullName, setCreatorFullName] = useState(currentUserName);
  const [creatorPhotoUrl, setCreatorPhotoUrl] = useState("");
  const [creatorPhotoName, setCreatorPhotoName] = useState("");
  const [creatorPhotoUploading, setCreatorPhotoUploading] = useState(false);
  const [creatorIdDocUrl, setCreatorIdDocUrl] = useState("");
  const [creatorIdDocName, setCreatorIdDocName] = useState("");
  const [creatorIdDocUploading, setCreatorIdDocUploading] = useState(false);
  const [creatorIdDocVersoUrl, setCreatorIdDocVersoUrl] = useState("");
  const [creatorIdDocVersoName, setCreatorIdDocVersoName] = useState("");
  const [creatorIdDocVersoUploading, setCreatorIdDocVersoUploading] = useState(false);
  const portraitInputRef = useRef<HTMLInputElement | null>(null);
  const rectoInputRef = useRef<HTMLInputElement | null>(null);
  const versoInputRef = useRef<HTMLInputElement | null>(null);

  const [guarantorId, setGuarantorId] = useState("");
  const [guarantorQuery, setGuarantorQuery] = useState("");
  const [selectedGuarantor, setSelectedGuarantor] = useState<EligibleGuarantor | null>(null);
  const [eligibleGuarantors, setEligibleGuarantors] = useState<EligibleGuarantor[]>([]);
  const [loadingGuarantors, setLoadingGuarantors] = useState(false);
  const [guarantorSearched, setGuarantorSearched] = useState(false);

  // Step 3 — Finances & Rules
  const [amountInput, setAmountInput] = useState("2500");
  const [maxSlots, setMaxSlots] = useState<string>(String(Math.max(10, creationConfig.minSlots)));
  const [limitTime, setLimitTime] = useState("18:30");
  const [feeInput, setFeeInput] = useState("");
  const [additionalFeePayoutPct, setAdditionalFeePayoutPct] = useState(100);
  const [fineInput, setFineInput] = useState("500");
  const [penaltyBeneficiaryPct, setPenaltyBeneficiaryPct] = useState(100);

  const availableAdminActions = useMemo(
    () => creationConfig.actions.filter((a) => a.enabledByAdmin),
    [creationConfig.actions],
  );
  const enabledKeys = useMemo(
    () => new Set(availableAdminActions.map((a) => a.key)),
    [availableAdminActions],
  );
  const featureToggleActions = useMemo(
    () => availableAdminActions.filter((a) => a.key !== "allow_emergency_fund"),
    [availableAdminActions],
  );

  const [selectedActions, setSelectedActions] = useState<string[]>(() =>
    availableAdminActions.filter((a) => a.defaultSelected).map((a) => a.key),
  );
  const [emergencyFundEnabled, setEmergencyFundEnabled] = useState(false);
  const [emergencyFundName, setEmergencyFundName] = useState("Caisse de secours");
  const [emergencyFundMinAmount, setEmergencyFundMinAmount] = useState("1000");
  const [emergencyFundRules, setEmergencyFundRules] = useState("");

  // Step 4 — Summary & Acceptance
  const [rulesAccepted, setRulesAccepted] = useState(false);

  const currencyInfo = CURRENCY_OPTIONS.find((c) => c.value === currency) ?? CURRENCY_OPTIONS[0];
  const countryInfo = COUNTRY_OPTIONS.find((c) => c.value === country) ?? COUNTRY_OPTIONS[0];
  const currencyShort = currencyInfo.shortLabel;

  const parsedUnitAmount = parseInt(amountInput, 10) || 0;
  const parsedSlotsCount = parseInt(maxSlots, 10) || creationConfig.minSlots;
  const simulatedPlatformFee = useMemo(
    () => calculatePrivatePlatformFee(parsedUnitAmount, parsedSlotsCount),
    [parsedUnitAmount, parsedSlotsCount],
  );

  function clearFieldError(key: string) {
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function handleCountryChange(nextCountry: CountryCode) {
    setCountry(nextCountry);
    if (!currencyManuallyPicked) {
      const matched = COUNTRY_OPTIONS.find((c) => c.value === nextCountry);
      if (matched) setCurrency(matched.defaultCurrency);
    }
  }

  function handleTypeChange(nextType: string) {
    const typed = nextType as TontineType;
    setType(typed);
    const nextDates = getNextValidStartDates(typed, 12);
    setStartDate(nextDates[0] || "");
  }

  function toggleSelectedAction(key: string) {
    setSelectedActions((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  }

  function handleEmergencyToggle(next: boolean) {
    setEmergencyFundEnabled(next);
    setSelectedActions((prev) => {
      if (next) return prev.includes("allow_emergency_fund") ? prev : [...prev, "allow_emergency_fund"];
      return prev.filter((k) => k !== "allow_emergency_fund");
    });
  }

  function handleGuarantorQueryChange(nextValue: string) {
    setGuarantorQuery(nextValue);
    if (nextValue.trim().length < 2) {
      setEligibleGuarantors([]);
      setGuarantorSearched(false);
      setLoadingGuarantors(false);
    } else {
      setLoadingGuarantors(true);
    }
  }

  // Guarantor search debounce
  useEffect(() => {
    const trimmed = guarantorQuery.trim();
    if (trimmed.length < 2) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/private-tontines/eligible-guarantors?q=${encodeURIComponent(trimmed)}`);
        if (res.ok && active) {
          const data = await res.json();
          setEligibleGuarantors(data.guarantors || []);
          setGuarantorSearched(true);
        }
      } catch {
        // Ignore network errors while typing
      } finally {
        if (active) setLoadingGuarantors(false);
      }
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [guarantorQuery]);

  async function handleFileUpload(file: File, docType: "photo" | "id_doc" | "id_doc_verso") {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("type", docType);
    if (docType === "photo") setCreatorPhotoUploading(true);
    else if (docType === "id_doc") setCreatorIdDocUploading(true);
    else setCreatorIdDocVersoUploading(true);
    setStepError(null);

    try {
      const res = await fetch("/api/private-tontines/upload-doc", {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        const errMsg = data.error || "Erreur lors du téléversement du fichier.";
        setStepError(errMsg);
        if (docType === "photo") setFieldErrors((prev) => ({ ...prev, creatorPhotoUrl: errMsg }));
        else if (docType === "id_doc") setFieldErrors((prev) => ({ ...prev, creatorIdDocUrl: errMsg }));
        return;
      }
      const uploadedUrl = data.url || data.fileUrl;
      if (docType === "photo") {
        setCreatorPhotoUrl(uploadedUrl);
        setCreatorPhotoName(file.name);
        clearFieldError("creatorPhotoUrl");
      } else if (docType === "id_doc") {
        setCreatorIdDocUrl(uploadedUrl);
        setCreatorIdDocName(file.name);
        clearFieldError("creatorIdDocUrl");
      } else {
        setCreatorIdDocVersoUrl(uploadedUrl);
        setCreatorIdDocVersoName(file.name);
      }
    } catch {
      setStepError("Erreur réseau lors du téléversement.");
    } finally {
      if (docType === "photo") setCreatorPhotoUploading(false);
      else if (docType === "id_doc") setCreatorIdDocUploading(false);
      else setCreatorIdDocVersoUploading(false);
    }
  }

  function validateStep(targetStep: 1 | 2 | 3): boolean {
    setStepError(null);
    const errs: Record<string, string> = {};

    if (targetStep === 1) {
      if (title.trim().length < 3) {
        errs.title = isFr
          ? "Veuillez saisir un nom d'au moins 3 caractères."
          : "Please enter a name of at least 3 characters.";
      }
      if (!startDate) {
        errs.startDate = isFr ? "Veuillez choisir une date de démarrage." : "Please pick a start date.";
      }
    } else if (targetStep === 2) {
      if (creatorPhotoUploading || creatorIdDocUploading || creatorIdDocVersoUploading) {
        setStepError(
          isFr
            ? "Veuillez attendre la fin du téléversement de votre document."
            : "Please wait for file upload to finish.",
        );
        return false;
      }
      if (creatorFullName.trim().length < 3) {
        errs.creatorFullName = isFr
          ? "Veuillez renseigner votre nom complet."
          : "Please enter your full name.";
      }
      if (!creatorPhotoUrl) {
        errs.creatorPhotoUrl = isFr
          ? "Photo portrait requise."
          : "Portrait photo required.";
      }
      if (!creatorIdDocUrl) {
        errs.creatorIdDocUrl = isFr
          ? "Pièce d'identité (Recto) requise."
          : "ID document (front) required.";
      }
      if (!guarantorId) {
        errs.guarantorId = isFr
          ? "Veuillez rechercher et sélectionner un garant."
          : "Please search and select a guarantor.";
      }
    } else if (targetStep === 3) {
      const amt = Number(amountInput || "0");
      if (!Number.isFinite(amt) || amt < creationConfig.minAmount || amt > creationConfig.maxAmount) {
        errs.amount = isFr
          ? `Mise comprise entre ${formatNumberSpaced(creationConfig.minAmount)} et ${formatNumberSpaced(creationConfig.maxAmount)} FCFA.`
          : `Amount must be between ${creationConfig.minAmount} and ${creationConfig.maxAmount}.`;
      }
      const slots = Number(maxSlots || "0");
      if (!Number.isFinite(slots) || slots < creationConfig.minSlots) {
        errs.maxSlots = isFr
          ? `Minimum ${creationConfig.minSlots} places requis.`
          : `Minimum ${creationConfig.minSlots} slots required.`;
      } else if (slots > creationConfig.maxSlotsLimit) {
        errs.maxSlots = isFr
          ? `Maximum ${creationConfig.maxSlotsLimit} places autorisé.`
          : `Maximum ${creationConfig.maxSlotsLimit} slots allowed.`;
      }
    }

    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setStepError(
        Object.values(errs)[0] ||
          (isFr ? "Veuillez compléter les champs obligatoires." : "Please fill all required fields."),
      );
      return false;
    }

    setFieldErrors({});
    return true;
  }

  function handleNext() {
    if (step === 1 && validateStep(1)) setStep(2);
    else if (step === 2 && validateStep(2)) setStep(3);
    else if (step === 3 && validateStep(3)) setStep(4);
  }

  function handleBack() {
    setStepError(null);
    if (step > 1) setStep((s) => (s - 1) as 1 | 2 | 3 | 4);
    else onClose();
  }

  async function handleSubmit() {
    if (!validateStep(1) || !validateStep(2) || !validateStep(3)) return;
    if (!rulesAccepted) {
      setFieldErrors({ rulesAccepted: "Vous devez accepter le règlement officiel DIVA Asso." });
      setStepError(
        isFr
          ? "Veuillez cocher l'acceptation du règlement officiel avant de soumettre."
          : "Please accept the official rules before submitting.",
      );
      return;
    }

    setCreating(true);
    setStepError(null);
    try {
      const finalIdDocUrl = creatorIdDocVersoUrl ? `${creatorIdDocUrl},${creatorIdDocVersoUrl}` : creatorIdDocUrl;
      const res = await fetch("/api/private-tontines", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim() || undefined,
          country,
          currency,
          type,
          amount: Number(amountInput),
          fee: Number(feeInput || "0"),
          fineAmountPerPeriod: selectedActions.includes("allow_fines") ? Number(fineInput || "0") : 0,
          startDate,
          limitTime,
          maxSlots: Number(maxSlots),
          creatorParticipates,
          privateAdditionalFeePayoutPct: additionalFeePayoutPct,
          privatePenaltyBeneficiaryPct: penaltyBeneficiaryPct,
          selectedActions,
          rulesAccepted: true,
          creatorFullName: creatorFullName.trim(),
          creatorPhotoUrl,
          creatorIdDocUrl: finalIdDocUrl,
          guarantorId,
          emergencyFund: emergencyFundEnabled
            ? {
                enabled: true,
                name: emergencyFundName.trim() || "Caisse de secours",
                minimumAmount: parseInt(emergencyFundMinAmount, 10) || 1000,
                description: emergencyFundRules.trim() || undefined,
              }
            : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStepError(data.error || "Erreur lors de la création");
        return;
      }

      const successMsg =
        data.message ||
        (isFr
          ? "Demande envoyée ! Le garant désigné a été notifié. Dès acceptation du garant et validation par l'administration DIVA Asso, votre lien d'invitation sécurisé apparaîtra ici."
          : "Submitted! Awaiting guarantor acceptance and DIVA Asso admin approval.");
      await onCreated(successMsg);
    } catch {
      setStepError("Erreur réseau lors de la création.");
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[60] bg-surface text-on-surface flex flex-col overflow-y-auto antialiased">
      {/* TopAppBar (Focused Wizard Header + 4-Segment Progress Bar) */}
      <header className="sticky top-0 z-40 w-full bg-surface-container-lowest shadow-sm">
        <div className="w-full max-w-md mx-auto px-4 pt-3 pb-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                aria-label={isFr ? "Retour" : "Back"}
                onClick={handleBack}
                className="w-9 h-9 -ml-1.5 rounded-full text-on-surface hover:bg-surface-container-low active:scale-95 transition-all flex items-center justify-center cursor-pointer shrink-0"
              >
                <span className="material-symbols-outlined text-[22px]">arrow_back</span>
              </button>
              <h1 className="text-[18px] leading-[24px] font-bold tracking-tight text-on-surface truncate">
                {isFr ? "Créer ma cotisation" : "Create my cotisation"}
              </h1>
            </div>

            <span
              className={`inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold shrink-0 ${
                step === 1
                  ? "bg-amber-100 text-amber-900"
                  : "bg-emerald-100 text-emerald-900"
              }`}
            >
              {isFr ? `Étape ${step}/4` : `Step ${step}/4`}
            </span>
          </div>

          {/* 4-segment progress bar */}
          <div
            role="progressbar"
            aria-valuenow={step}
            aria-valuemin={1}
            aria-valuemax={4}
            aria-label={`Progression : étape ${step} sur 4`}
            className="grid grid-cols-4 gap-1.5"
          >
            {[1, 2, 3, 4].map((seg) => (
              <div
                key={seg}
                className={`h-1.5 rounded-full transition-colors duration-200 ${
                  seg <= step ? "bg-emerald-800" : "bg-surface-container-high"
                }`}
              />
            ))}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-md mx-auto px-4 pt-4 pb-28 space-y-4">
        {stepError && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-semibold flex items-start gap-2">
            <span className="material-symbols-outlined text-[18px] shrink-0">error</span>
            <span>{stepError}</span>
          </div>
        )}

        {/* ═══════════════ ÉTAPE 1/4 : IDENTITÉ, RÔLE & CYCLE ═══════════════ */}
        {step === 1 && (
          <>
            {/* Section 1 & 2 : Identité du groupe */}
            <section className="bg-surface-container-lowest rounded-xl border border-outline-variant/60 p-4 space-y-3">
              <div className="flex items-center gap-2 pb-0.5">
                <span className="material-symbols-outlined text-emerald-800 text-[20px]">badge</span>
                <h2 className="text-[14px] font-semibold text-on-surface">
                  {isFr ? "Identité du groupe" : "Group Identity"}
                </h2>
              </div>

              <div className="space-y-1.5">
                <label className="block text-[12px] font-medium text-on-surface" htmlFor="nom-cotisation">
                  {isFr ? "Nom de la cotisation" : "Cotisation Name"} <span className="text-red-600">*</span>
                </label>
                <input
                  id="nom-cotisation"
                  type="text"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    clearFieldError("title");
                  }}
                  placeholder={isFr ? "Ex: Tontine Solidarité Famille" : "Ex: Family Solidarity Tontine"}
                  className={`w-full h-[42px] px-3 rounded-lg bg-surface-container-lowest border text-[14px] text-on-surface placeholder:text-outline focus:outline-none focus:ring-2 focus:ring-emerald-700/20 transition-all ${
                    fieldErrors.title ? "border-red-500" : "border-emerald-700/70 focus:border-emerald-800"
                  }`}
                />
                {fieldErrors.title && (
                  <p className="text-[11px] font-semibold text-red-600">{fieldErrors.title}</p>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="block text-[12px] font-medium text-on-surface" htmlFor="desc-cotisation">
                  {isFr ? "Description / Objectif" : "Description / Goal"}
                </label>
                <textarea
                  id="desc-cotisation"
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={isFr ? "Ex: Épargne hebdomadaire et entraide mutuelle" : "Ex: Weekly group savings"}
                  className="w-full px-3 py-2 rounded-lg bg-surface-container-lowest border border-outline-variant text-[14px] text-on-surface placeholder:text-outline focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700 resize-none transition-all"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="block text-[12px] font-medium text-on-surface" htmlFor="pays">
                    {isFr ? "Pays" : "Country"} <span className="text-red-600">*</span>
                  </label>
                  <div className="relative">
                    <select
                      id="pays"
                      value={country}
                      onChange={(e) => handleCountryChange(e.target.value as CountryCode)}
                      className="w-full h-[42px] pl-3 pr-8 rounded-lg bg-surface-container-lowest border border-outline-variant text-[14px] text-on-surface appearance-none focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700 transition-all cursor-pointer"
                    >
                      {COUNTRY_OPTIONS.map((c) => (
                        <option key={c.value} value={c.value}>
                          {c.flag} {c.label}
                        </option>
                      ))}
                    </select>
                    <span className="material-symbols-outlined absolute right-2 top-1/2 -translate-y-1/2 text-on-surface-variant pointer-events-none text-[20px]">
                      expand_more
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[12px] font-medium text-on-surface" htmlFor="monnaie">
                    {isFr ? "Monnaie" : "Currency"} <span className="text-red-600">*</span>
                  </label>
                  <div className="relative">
                    <select
                      id="monnaie"
                      value={currency}
                      onChange={(e) => {
                        setCurrency(e.target.value as CurrencyCode);
                        setCurrencyManuallyPicked(true);
                      }}
                      className="w-full h-[42px] pl-3 pr-8 rounded-lg bg-surface-container-lowest border border-outline-variant text-[14px] text-on-surface appearance-none focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700 transition-all cursor-pointer"
                    >
                      {CURRENCY_OPTIONS.map((cur) => (
                        <option key={cur.value} value={cur.value}>
                          {cur.label}
                        </option>
                      ))}
                    </select>
                    <span className="material-symbols-outlined absolute right-2 top-1/2 -translate-y-1/2 text-on-surface-variant pointer-events-none text-[20px]">
                      expand_more
                    </span>
                  </div>
                </div>
              </div>

              {(country !== "CM" || currency !== "XAF") && (
                <div className="flex items-start gap-1.5 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-2">
                  <span className="material-symbols-outlined text-[15px] shrink-0 mt-0.5">info</span>
                  <span>
                    {isFr
                      ? "Le pays et la monnaie sont enregistrés dans la fiche du groupe. Note : le portefeuille et les paiements Mobile Money actuels traitent les opérations en FCFA (XAF)."
                      : "Country and currency are saved on the group profile. Note: current wallet & Mobile Money payments operate in XAF."}
                  </span>
                </div>
              )}
            </section>

            {/* Section 3 : Votre rôle dans la cotisation */}
            <section className="bg-surface-container-lowest rounded-xl border border-outline-variant/60 p-4 space-y-3">
              <div className="flex items-center gap-2 pb-0.5">
                <span className="material-symbols-outlined text-emerald-800 text-[20px]">
                  admin_panel_settings
                </span>
                <h2 className="text-[14px] font-semibold text-on-surface">
                  {isFr ? "Votre rôle dans la cotisation" : "Your role in the cotisation"}
                </h2>
              </div>

              <div className="space-y-2">
                <label
                  className={`block cursor-pointer rounded-xl p-3 transition-all duration-150 ${
                    creatorParticipates
                      ? "border-2 border-emerald-700 bg-emerald-50/70"
                      : "border border-outline-variant bg-surface-container-lowest hover:bg-surface-container-low"
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <input
                      type="radio"
                      name="creatorRole"
                      checked={creatorParticipates}
                      onChange={() => setCreatorParticipates(true)}
                      className="sr-only"
                    />
                    <div
                      className={`mt-0.5 w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 bg-surface-container-lowest ${
                        creatorParticipates ? "border-emerald-800" : "border-outline"
                      }`}
                    >
                      <div
                        className={`w-2.5 h-2.5 rounded-full transition-colors ${
                          creatorParticipates ? "bg-emerald-800" : "bg-transparent"
                        }`}
                      />
                    </div>
                    <div className="space-y-0.5">
                      <div
                        className={`text-[14px] font-semibold ${
                          creatorParticipates ? "text-emerald-900" : "text-on-surface"
                        }`}
                      >
                        {isFr ? "Gestionnaire & Membre participant" : "Manager & Participating Member"}
                      </div>
                      <p className="text-[12px] text-on-surface-variant">
                        {isFr
                          ? "Vous cotisez et bouffez comme chaque membre"
                          : "You contribute and receive payouts like every member"}
                      </p>
                    </div>
                  </div>
                </label>

                <label
                  className={`block cursor-pointer rounded-xl p-3 transition-all duration-150 ${
                    !creatorParticipates
                      ? "border-2 border-emerald-700 bg-emerald-50/70"
                      : "border border-outline-variant bg-surface-container-lowest hover:bg-surface-container-low"
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <input
                      type="radio"
                      name="creatorRole"
                      checked={!creatorParticipates}
                      onChange={() => setCreatorParticipates(false)}
                      className="sr-only"
                    />
                    <div
                      className={`mt-0.5 w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 bg-surface-container-lowest ${
                        !creatorParticipates ? "border-emerald-800" : "border-outline"
                      }`}
                    >
                      <div
                        className={`w-2.5 h-2.5 rounded-full transition-colors ${
                          !creatorParticipates ? "bg-emerald-800" : "bg-transparent"
                        }`}
                      />
                    </div>
                    <div className="space-y-0.5">
                      <div
                        className={`text-[14px] font-semibold ${
                          !creatorParticipates ? "text-emerald-900" : "text-on-surface"
                        }`}
                      >
                        {isFr ? "Gestionnaire uniquement" : "Manager only"}
                      </div>
                      <p className="text-[12px] text-on-surface-variant">
                        {isFr
                          ? "Vous pilotez sans cotiser ni bouffer"
                          : "You manage the group without contributing"}
                      </p>
                    </div>
                  </div>
                </label>
              </div>
            </section>

            {/* Section 4 : Calendrier du cycle */}
            <section className="bg-surface-container-lowest rounded-xl border border-outline-variant/60 p-4 space-y-3">
              <div className="flex items-center gap-2 pb-0.5">
                <span className="material-symbols-outlined text-emerald-800 text-[20px]">
                  calendar_month
                </span>
                <h2 className="text-[14px] font-semibold text-on-surface">
                  {isFr ? "Calendrier du cycle" : "Cycle Schedule"}
                </h2>
              </div>

              <div className="space-y-1.5">
                <label className="block text-[12px] font-medium text-on-surface" htmlFor="frequence">
                  {isFr ? "Fréquence du cycle" : "Cycle Frequency"} <span className="text-red-600">*</span>
                </label>
                <div className="relative">
                  <select
                    id="frequence"
                    value={type}
                    onChange={(e) => handleTypeChange(e.target.value)}
                    className="w-full h-[42px] pl-3 pr-9 rounded-lg bg-surface-container-lowest border border-emerald-700/70 text-[14px] text-on-surface appearance-none focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-800 transition-all cursor-pointer"
                  >
                    {PRIVATE_CADENCE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <span className="material-symbols-outlined absolute right-2.5 top-1/2 -translate-y-1/2 text-on-surface-variant pointer-events-none text-[20px]">
                    expand_more
                  </span>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-[12px] font-medium text-on-surface" htmlFor="date-demarrage">
                  {isFr ? "Date de démarrage" : "Start Date"} <span className="text-red-600">*</span>
                </label>
                <div className="relative">
                  <select
                    id="date-demarrage"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="w-full h-[42px] pl-3 pr-9 rounded-lg bg-surface-container-lowest border border-outline-variant text-[14px] text-on-surface appearance-none focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700 transition-all cursor-pointer"
                  >
                    {validDatesForType.map((d) => (
                      <option key={d} value={d}>
                        {formatDateFr(d)}
                      </option>
                    ))}
                  </select>
                  <span className="material-symbols-outlined absolute right-2.5 top-1/2 -translate-y-1/2 text-emerald-800 pointer-events-none text-[20px]">
                    event
                  </span>
                </div>
                <div className="flex items-center gap-1.5 pt-0.5 text-on-surface-variant">
                  <span className="material-symbols-outlined text-[15px] text-amber-700">info</span>
                  <span className="text-[12px]">
                    {isFr
                      ? "Respecte strictement la fréquence choisie"
                      : "Strictly matches the chosen cycle frequency"}
                  </span>
                </div>
              </div>
            </section>
          </>
        )}

        {/* ═══════════════ ÉTAPE 2/4 : VÉRIFICATION KYC & GARANT ═══════════════ */}
        {step === 2 && (
          <>
            {/* Top verification banner */}
            <div className="flex items-center gap-3 p-3 rounded-xl bg-emerald-50 border border-emerald-200">
              <div className="shrink-0 w-9 h-9 rounded-lg bg-emerald-800/10 flex items-center justify-center text-emerald-800">
                <span
                  className="material-symbols-outlined text-[20px]"
                  style={{ fontVariationSettings: "'FILL' 1" }}
                >
                  shield_person
                </span>
              </div>
              <p className="text-[14px] font-semibold text-emerald-950 leading-snug">
                {isFr
                  ? "Vérification d'identité & Cautionnement garant (Obligatoire)"
                  : "Identity Verification & Guarantor Backing (Required)"}
              </p>
            </div>

            {/* 1. Nom et prénoms complets du créateur */}
            <section className="bg-surface-container-lowest p-4 rounded-xl border border-outline-variant/60 space-y-2">
              <label className="block text-[14px] font-medium text-on-surface" htmlFor="creatorName">
                {isFr ? "Nom et prénom(s) complets du créateur" : "Creator full name"}{" "}
                <span className="text-red-600">*</span>
              </label>
              <div className="relative">
                <input
                  id="creatorName"
                  type="text"
                  value={creatorFullName}
                  onChange={(e) => {
                    setCreatorFullName(e.target.value);
                    clearFieldError("creatorFullName");
                  }}
                  placeholder="Ex : Kouadio Jean-Marc"
                  className={`w-full h-[42px] pl-3 pr-9 rounded-lg bg-surface-container-lowest border text-[14px] text-on-surface focus:outline-none focus:ring-2 focus:ring-emerald-700/20 transition-colors ${
                    fieldErrors.creatorFullName
                      ? "border-red-500"
                      : "border-emerald-700/70 focus:border-emerald-800"
                  }`}
                />
                {creatorFullName.trim().length >= 3 && (
                  <span className="material-symbols-outlined text-[18px] text-emerald-800 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none">
                    check_circle
                  </span>
                )}
              </div>
              {fieldErrors.creatorFullName && (
                <p className="text-[11px] font-semibold text-red-600">{fieldErrors.creatorFullName}</p>
              )}
            </section>

            {/* 2. Pièces justificatives */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <h2 className="text-[14px] font-semibold text-on-surface">
                  {isFr ? "Pièces justificatives" : "Supporting documents"}
                </h2>
                <span className="text-[12px] text-on-surface-variant">Formats : JPG, PNG, PDF</span>
              </div>

              <div className="space-y-3">
                {/* Document 1 : Portrait */}
                <div
                  className={`p-3 rounded-xl flex flex-col gap-2.5 transition-colors ${
                    creatorPhotoUrl
                      ? "bg-emerald-50/50 border border-solid border-emerald-700/50"
                      : fieldErrors.creatorPhotoUrl
                        ? "bg-red-50/40 border border-dashed border-red-400"
                        : "bg-surface-container-lowest border border-dashed border-outline-variant"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-lg bg-surface-container-low flex items-center justify-center text-emerald-800 shrink-0">
                        <span className="material-symbols-outlined text-[22px]">photo_camera</span>
                      </div>
                      <div className="min-w-0">
                        <p className="text-[14px] font-semibold text-on-surface">
                          1. {isFr ? "Photo portrait du créateur" : "Creator portrait photo"}{" "}
                          <span className="text-red-600">*</span>
                        </p>
                        <p
                          className={`text-[12px] truncate ${
                            creatorPhotoUrl ? "text-emerald-800 font-medium" : "text-on-surface-variant"
                          }`}
                        >
                          {creatorPhotoUploading
                            ? isFr
                              ? "Téléversement en cours..."
                              : "Uploading..."
                            : creatorPhotoUrl
                              ? creatorPhotoName || (isFr ? "Photo enregistrée" : "Photo saved")
                              : isFr
                                ? "Aucun fichier sélectionné"
                                : "No file selected"}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold shrink-0 ${
                        creatorPhotoUrl
                          ? "bg-emerald-100 text-emerald-900"
                          : "bg-surface-container text-on-surface-variant"
                      }`}
                    >
                      {creatorPhotoUrl ? (isFr ? "Ajouté" : "Added") : isFr ? "Requis" : "Required"}
                    </span>
                  </div>

                  <div className="flex items-center justify-between pt-0.5">
                    <input
                      ref={portraitInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleFileUpload(f, "photo");
                      }}
                    />
                    <button
                      type="button"
                      disabled={creatorPhotoUploading}
                      onClick={() => portraitInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#064e3b] hover:bg-[#003527] text-white text-[12px] font-medium active:scale-95 transition-all cursor-pointer disabled:opacity-60"
                    >
                      {creatorPhotoUploading ? (
                        <LoadingSpinner />
                      ) : (
                        <span className="material-symbols-outlined text-[16px]">add_a_photo</span>
                      )}
                      <span>
                        {creatorPhotoUrl
                          ? isFr
                            ? "Modifier la photo"
                            : "Change photo"
                          : isFr
                            ? "Ajouter une photo"
                            : "Add photo"}
                      </span>
                    </button>
                  </div>
                </div>

                {/* Document 2 : CNI / Passeport Recto */}
                <div
                  className={`p-3 rounded-xl flex flex-col gap-2.5 transition-colors ${
                    creatorIdDocUrl
                      ? "bg-emerald-50/50 border border-solid border-emerald-700/50"
                      : fieldErrors.creatorIdDocUrl
                        ? "bg-red-50/40 border border-dashed border-red-400"
                        : "bg-surface-container-lowest border border-dashed border-outline-variant"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-lg bg-surface-container-low flex items-center justify-center text-emerald-800 shrink-0">
                        <span className="material-symbols-outlined text-[22px]">badge</span>
                      </div>
                      <div className="min-w-0">
                        <p className="text-[14px] font-semibold text-on-surface">
                          2. {isFr ? "CNI / Récépissé / Passeport (Recto)" : "National ID / Passport (Front)"}{" "}
                          <span className="text-red-600">*</span>
                        </p>
                        <p
                          className={`text-[12px] truncate ${
                            creatorIdDocUrl ? "text-emerald-800 font-medium" : "text-on-surface-variant"
                          }`}
                        >
                          {creatorIdDocUploading
                            ? isFr
                              ? "Téléversement en cours..."
                              : "Uploading..."
                            : creatorIdDocUrl
                              ? creatorIdDocName || (isFr ? "Document (Recto) enregistré" : "Front ID saved")
                              : isFr
                                ? "Aucun fichier sélectionné"
                                : "No file selected"}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold shrink-0 ${
                        creatorIdDocUrl
                          ? "bg-emerald-100 text-emerald-900"
                          : "bg-surface-container text-on-surface-variant"
                      }`}
                    >
                      {creatorIdDocUrl ? (isFr ? "Ajouté" : "Added") : isFr ? "Requis" : "Required"}
                    </span>
                  </div>

                  <div className="flex items-center justify-between pt-0.5">
                    <input
                      ref={rectoInputRef}
                      type="file"
                      accept="image/*,application/pdf,.pdf"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleFileUpload(f, "id_doc");
                      }}
                    />
                    <button
                      type="button"
                      disabled={creatorIdDocUploading}
                      onClick={() => rectoInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#064e3b] hover:bg-[#003527] text-white text-[12px] font-medium active:scale-95 transition-all cursor-pointer disabled:opacity-60"
                    >
                      {creatorIdDocUploading ? (
                        <LoadingSpinner />
                      ) : (
                        <span className="material-symbols-outlined text-[16px]">upload_file</span>
                      )}
                      <span>
                        {creatorIdDocUrl
                          ? isFr
                            ? "Remplacer Recto"
                            : "Replace Front"
                          : isFr
                            ? "Importer Recto"
                            : "Upload Front"}
                      </span>
                    </button>
                  </div>
                </div>

                {/* Document 3 : CNI Verso (optionnel) */}
                <div
                  className={`p-3 rounded-xl flex flex-col gap-2.5 transition-colors ${
                    creatorIdDocVersoUrl
                      ? "bg-emerald-50/50 border border-solid border-emerald-700/50"
                      : "bg-surface-container-lowest border border-dashed border-outline-variant"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-lg bg-surface-container-low flex items-center justify-center text-on-surface-variant shrink-0">
                        <span className="material-symbols-outlined text-[22px]">credit_card</span>
                      </div>
                      <div className="min-w-0">
                        <p className="text-[14px] font-semibold text-on-surface">
                          3. {isFr ? "CNI (Verso - optionnel)" : "ID Card (Back - optional)"}
                        </p>
                        <p
                          className={`text-[12px] truncate ${
                            creatorIdDocVersoUrl ? "text-emerald-800 font-medium" : "text-on-surface-variant"
                          }`}
                        >
                          {creatorIdDocVersoUploading
                            ? isFr
                              ? "Téléversement en cours..."
                              : "Uploading..."
                            : creatorIdDocVersoUrl
                              ? creatorIdDocVersoName || (isFr ? "Verso enregistré" : "Back ID saved")
                              : isFr
                                ? "Aucun fichier sélectionné"
                                : "No file selected"}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold shrink-0 ${
                        creatorIdDocVersoUrl
                          ? "bg-emerald-100 text-emerald-900"
                          : "bg-surface-container-low text-on-surface-variant"
                      }`}
                    >
                      {creatorIdDocVersoUrl ? (isFr ? "Ajouté" : "Added") : isFr ? "Optionnel" : "Optional"}
                    </span>
                  </div>

                  <div className="flex items-center justify-between pt-0.5">
                    <input
                      ref={versoInputRef}
                      type="file"
                      accept="image/*,application/pdf,.pdf"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleFileUpload(f, "id_doc_verso");
                      }}
                    />
                    <button
                      type="button"
                      disabled={creatorIdDocVersoUploading}
                      onClick={() => versoInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-surface-container-high text-on-surface text-[12px] font-medium hover:bg-surface-variant active:scale-95 transition-all cursor-pointer disabled:opacity-60"
                    >
                      {creatorIdDocVersoUploading ? (
                        <LoadingSpinner />
                      ) : (
                        <span className="material-symbols-outlined text-[16px]">upload_file</span>
                      )}
                      <span>
                        {creatorIdDocVersoUrl
                          ? isFr
                            ? "Remplacer Verso"
                            : "Replace Back"
                          : isFr
                            ? "Importer Verso"
                            : "Upload Back"}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            </section>

            {/* 3. Section "Qui est votre Garant ? *" */}
            <section className="bg-surface-container-lowest p-4 rounded-xl border border-outline-variant/60 space-y-2.5">
              <label className="block text-[14px] font-semibold text-on-surface" htmlFor="guarantorSearch">
                {isFr ? "Qui est votre Garant ?" : "Who is your Guarantor?"}{" "}
                <span className="text-red-600">*</span>
              </label>

              {selectedGuarantor ? (
                <div className="flex items-center justify-between p-3 rounded-xl bg-emerald-50 border border-emerald-400">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-full bg-[#064e3b] text-white font-bold flex items-center justify-center text-sm shrink-0">
                      {selectedGuarantor.name.charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-bold text-xs text-slate-900 truncate">
                          {selectedGuarantor.name}
                        </span>
                        <span className="text-[10px] bg-amber-100 text-amber-900 font-bold px-1.5 py-0.5 rounded-full">
                          ⭐ {selectedGuarantor.stars ?? 5}/5
                        </span>
                      </div>
                      <p className="text-[11px] text-emerald-800 font-medium truncate">
                        {selectedGuarantor.publicSessionTitle}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedGuarantor(null);
                      setGuarantorId("");
                      setGuarantorQuery("");
                      setEligibleGuarantors([]);
                      setGuarantorSearched(false);
                    }}
                    className="px-2.5 py-1 text-xs font-semibold text-on-surface hover:text-red-700 rounded-lg border border-outline-variant bg-surface-container-lowest shrink-0 ml-2 cursor-pointer"
                  >
                    {isFr ? "Changer" : "Change"}
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="relative">
                    <span className="material-symbols-outlined text-[20px] text-on-surface-variant absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none">
                      search
                    </span>
                    <input
                      id="guarantorSearch"
                      type="text"
                      value={guarantorQuery}
                      onChange={(e) => handleGuarantorQueryChange(e.target.value)}
                      placeholder={
                        isFr
                          ? "Entrez le nom ou l'e-mail de votre garant"
                          : "Enter your guarantor's name or email"
                      }
                      className={`w-full h-[42px] pl-10 pr-9 rounded-lg bg-surface-container-lowest border text-[14px] text-on-surface placeholder:text-outline focus:outline-none focus:ring-2 focus:ring-emerald-700/20 transition-colors ${
                        fieldErrors.guarantorId
                          ? "border-red-500"
                          : "border-outline-variant focus:border-emerald-800"
                      }`}
                    />
                    {loadingGuarantors && (
                      <div className="absolute right-3 top-1/2 -translate-y-1/2">
                        <LoadingSpinner />
                      </div>
                    )}
                  </div>

                  {guarantorQuery.trim().length > 0 && guarantorQuery.trim().length < 2 && (
                    <p className="text-[11px] text-on-surface-variant">
                      {isFr ? "Tapez au moins 2 caractères pour rechercher..." : "Type at least 2 characters..."}
                    </p>
                  )}

                  {guarantorSearched && !loadingGuarantors && eligibleGuarantors.length === 0 && (
                    <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                      {isFr
                        ? "Aucun membre actif d'une cotisation publique trouvé. Vérifiez le nom ou l'adresse e-mail exacte."
                        : "No active public cotisation member found with that name or email."}
                    </div>
                  )}

                  {eligibleGuarantors.length > 0 && (
                    <div className="flex flex-col gap-1 max-h-52 overflow-y-auto rounded-lg border border-emerald-300 bg-surface-container-lowest p-1.5 shadow-sm">
                      {eligibleGuarantors.map((g) => (
                        <button
                          key={g.id}
                          type="button"
                          onClick={() => {
                            setSelectedGuarantor(g);
                            setGuarantorId(g.id);
                            setGuarantorQuery("");
                            setEligibleGuarantors([]);
                            setGuarantorSearched(false);
                            clearFieldError("guarantorId");
                          }}
                          className="w-full text-left p-2 rounded-lg hover:bg-emerald-50 transition-colors flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <div className="w-8 h-8 rounded-full bg-emerald-100 text-emerald-900 font-bold flex items-center justify-center text-xs shrink-0">
                              {g.name.charAt(0).toUpperCase()}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="font-bold text-xs text-on-surface truncate">{g.name}</span>
                                <span className="text-[10px] bg-amber-100 text-amber-900 font-bold px-1.5 rounded-full">
                                  ⭐ {g.stars ?? 5}/5
                                </span>
                              </div>
                              <p className="text-[11px] text-emerald-800 truncate">{g.publicSessionTitle}</p>
                            </div>
                          </div>
                          <span className="text-[11px] font-semibold text-white bg-[#064e3b] px-2.5 py-1 rounded-md shrink-0">
                            {isFr ? "Sélectionner" : "Select"}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {fieldErrors.guarantorId && (
                <p className="text-[11px] font-semibold text-red-600">{fieldErrors.guarantorId}</p>
              )}

              <div className="flex items-start gap-2 pt-0.5">
                <span className="material-symbols-outlined text-[16px] text-amber-700 shrink-0 mt-0.5">
                  info
                </span>
                <p className="text-[12px] text-on-surface-variant leading-relaxed">
                  {isFr
                    ? "Votre garant recevra une alerte pour accepter ou refuser de cautionner votre cotisation."
                    : "Your guarantor will receive a notification to accept or decline backing your cotisation."}
                </p>
              </div>
            </section>
          </>
        )}

        {/* ═══════════════ ÉTAPE 3/4 : FINANCES & RÈGLES ═══════════════ */}
        {step === 3 && (
          <>
            <div className="flex items-center justify-between">
              <h2 className="text-[16px] font-semibold text-on-surface">
                {isFr ? "Finances & Règles" : "Finances & Rules"}
              </h2>
              <span className="text-[12px] text-on-surface-variant">
                {isFr ? "Champs * obligatoires" : "Required * fields"}
              </span>
            </div>

            {/* Bloc 1 : Paramètres financiers */}
            <section className="bg-surface-container-lowest rounded-xl border border-outline-variant/60 p-4 space-y-3">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-emerald-800 text-[20px]">payments</span>
                <h3 className="text-[14px] font-semibold text-on-surface">
                  {isFr ? "Paramètres financiers" : "Financial settings"}
                </h3>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] font-medium text-on-surface mb-1" htmlFor="mise-unitaire">
                    {isFr ? `Mise unitaire (${currencyShort})` : `Unit amount (${currencyShort})`}{" "}
                    <span className="text-red-600">*</span>
                  </label>
                  <input
                    id="mise-unitaire"
                    type="text"
                    inputMode="numeric"
                    value={amountInput}
                    onChange={(e) => {
                      setAmountInput(sanitizeNumericInput(e.target.value));
                      clearFieldError("amount");
                    }}
                    className={`w-full h-[42px] px-3 rounded-lg bg-surface-container-lowest border text-[14px] text-on-surface outline-none transition-colors ${
                      fieldErrors.amount
                        ? "border-red-500"
                        : "border-emerald-700/60 focus:border-emerald-800 focus:ring-1 focus:ring-emerald-800"
                    }`}
                  />
                  {fieldErrors.amount && (
                    <p className="text-[10px] font-semibold text-red-600 mt-1">{fieldErrors.amount}</p>
                  )}
                </div>

                <div>
                  <label className="block text-[12px] font-medium text-on-surface mb-1" htmlFor="places-tours">
                    {isFr
                      ? `Places / tours (min ${creationConfig.minSlots})`
                      : `Slots / turns (min ${creationConfig.minSlots})`}{" "}
                    <span className="text-red-600">*</span>
                  </label>
                  <input
                    id="places-tours"
                    type="text"
                    inputMode="numeric"
                    value={maxSlots}
                    onChange={(e) => {
                      setMaxSlots(sanitizeNumericInput(e.target.value));
                      clearFieldError("maxSlots");
                    }}
                    className={`w-full h-[42px] px-3 rounded-lg bg-surface-container-lowest border text-[14px] text-on-surface outline-none transition-colors ${
                      fieldErrors.maxSlots ||
                      (maxSlots && Number(maxSlots) < creationConfig.minSlots)
                        ? "border-red-500"
                        : "border-emerald-700/60 focus:border-emerald-800 focus:ring-1 focus:ring-emerald-800"
                    }`}
                  />
                  {(fieldErrors.maxSlots || (maxSlots && Number(maxSlots) < creationConfig.minSlots)) && (
                    <p className="text-[10px] font-semibold text-red-600 mt-1">
                      {fieldErrors.maxSlots || `Minimum ${creationConfig.minSlots} places requis.`}
                    </p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] font-medium text-on-surface mb-1" htmlFor="heure-limite">
                    {isFr ? "Heure limite" : "Cutoff time"}
                  </label>
                  <input
                    id="heure-limite"
                    type="time"
                    value={limitTime}
                    onChange={(e) => setLimitTime(e.target.value)}
                    className="w-full h-[42px] px-3 rounded-lg bg-surface-container-lowest border border-outline-variant focus:border-emerald-800 focus:ring-1 focus:ring-emerald-800 text-[14px] text-on-surface outline-none transition-colors"
                  />
                </div>

                <div>
                  <label
                    className="block text-[12px] font-medium text-on-surface mb-1"
                    htmlFor="frais-additionnels"
                  >
                    {isFr ? `Frais additionnels (${currencyShort})` : `Extra fees (${currencyShort})`}
                  </label>
                  <input
                    id="frais-additionnels"
                    type="text"
                    inputMode="numeric"
                    value={feeInput}
                    onChange={(e) => setFeeInput(sanitizeNumericInput(e.target.value))}
                    placeholder="Ex: 100"
                    className="w-full h-[42px] px-3 rounded-lg bg-surface-container-lowest border border-outline-variant focus:border-emerald-800 focus:ring-1 focus:ring-emerald-800 text-[14px] text-on-surface placeholder:text-outline outline-none transition-colors"
                  />
                </div>
              </div>

              {Number(feeInput) > 0 && enabledKeys.has("allow_custom_payout_split") && (
                <div className="bg-surface-container-low rounded-lg p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] font-medium text-on-surface">
                      Répartition frais :{" "}
                      <span className="text-emerald-800 font-semibold">
                        {additionalFeePayoutPct}% cagnotte
                      </span>{" "}
                      •{" "}
                      <span className="text-on-surface-variant">
                        {100 - additionalFeePayoutPct}% créateur
                      </span>
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={10}
                    value={additionalFeePayoutPct}
                    onChange={(e) => setAdditionalFeePayoutPct(Number(e.target.value))}
                    aria-label="Répartition des frais additionnels"
                    className="wizard-range w-full"
                  />
                </div>
              )}

              <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 flex items-start gap-2.5">
                <span className="material-symbols-outlined text-emerald-800 text-[18px] mt-0.5 shrink-0">
                  verified_user
                </span>
                <div className="text-[12px] text-emerald-950 leading-snug space-y-0.5">
                  <p>
                    <span className="font-semibold">Frais transparents DIVA Asso :</span> Entrée 5,1% • Sortie
                    0% (Retraits MTN MoMo &amp; Orange Money sans frais)
                  </p>
                  {simulatedPlatformFee.platformFeeAmount > 0 && (
                    <p className="text-[11px] text-emerald-800">
                      Estimation frais plateforme ({parsedSlotsCount} tours) :{" "}
                      {formatNumberSpaced(simulatedPlatformFee.platformFeeAmount)} FCFA
                    </p>
                  )}
                </div>
              </div>
            </section>

            {/* Bloc 2 : Amendes & Caisse de secours */}
            <section className="bg-surface-container-lowest rounded-xl border border-outline-variant/60 p-4 space-y-3">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-amber-700 text-[20px]">gavel</span>
                <h3 className="text-[14px] font-semibold text-on-surface">
                  {isFr ? "Amendes & Caisse de secours" : "Fines & Emergency Fund"}
                </h3>
              </div>

              {selectedActions.includes("allow_fines") && (
                <>
                  <div>
                    <label className="block text-[12px] font-medium text-on-surface mb-1" htmlFor="amende-retard">
                      {isFr ? `Amende de retard (${currencyShort})` : `Late fine (${currencyShort})`}
                    </label>
                    <input
                      id="amende-retard"
                      type="text"
                      inputMode="numeric"
                      value={fineInput}
                      onChange={(e) => setFineInput(sanitizeNumericInput(e.target.value))}
                      placeholder="Ex: 500"
                      className="w-full h-[42px] px-3 rounded-lg bg-surface-container-lowest border border-outline-variant focus:border-emerald-800 focus:ring-1 focus:ring-emerald-800 text-[14px] text-on-surface outline-none transition-colors"
                    />
                  </div>

                  {selectedActions.includes("allow_custom_penalty_split") && (
                    <div className="bg-surface-container-low rounded-lg p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[12px] font-medium text-on-surface">
                          Répartition :{" "}
                          <span className="text-emerald-800 font-semibold">
                            {penaltyBeneficiaryPct}% bénéficiaire
                          </span>{" "}
                          •{" "}
                          <span className="text-on-surface-variant">
                            {100 - penaltyBeneficiaryPct}% créateur
                          </span>
                        </span>
                      </div>
                      <input
                        type="range"
                        aria-label="Répartition des amendes"
                        min={0}
                        max={100}
                        step={10}
                        value={penaltyBeneficiaryPct}
                        onChange={(e) => setPenaltyBeneficiaryPct(Number(e.target.value))}
                        className="wizard-range w-full"
                      />
                    </div>
                  )}
                </>
              )}

              {enabledKeys.has("allow_emergency_fund") && (
                <>
                  <div className="flex items-center justify-between gap-3 pt-1">
                    <div className="flex items-center gap-2.5">
                      <span className="material-symbols-outlined text-amber-700 text-[20px] shrink-0">
                        shield
                      </span>
                      <span className="text-[14px] text-on-surface leading-tight">
                        {isFr
                          ? "Activer une caisse de secours (optionnelle & isolée)"
                          : "Enable emergency fund (optional & isolated)"}
                      </span>
                    </div>
                    <ToggleSwitch
                      checked={emergencyFundEnabled}
                      onChange={handleEmergencyToggle}
                      accent="amber"
                      ariaLabel="Activer une caisse de secours"
                    />
                  </div>

                  {emergencyFundEnabled && (
                    <div className="rounded-lg bg-amber-50/70 border border-amber-200 p-3 space-y-2.5">
                      <div className="grid grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-[11px] font-medium text-on-surface mb-1">
                            {isFr ? "Nom de la caisse" : "Fund name"}
                          </label>
                          <input
                            type="text"
                            value={emergencyFundName}
                            onChange={(e) => setEmergencyFundName(e.target.value)}
                            className="w-full h-[38px] px-2.5 rounded-lg bg-surface-container-lowest border border-outline-variant text-xs text-on-surface"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-on-surface mb-1">
                            {isFr ? `Min (${currencyShort})` : `Min (${currencyShort})`}
                          </label>
                          <input
                            type="text"
                            inputMode="numeric"
                            value={emergencyFundMinAmount}
                            onChange={(e) => setEmergencyFundMinAmount(sanitizeNumericInput(e.target.value))}
                            className="w-full h-[38px] px-2.5 rounded-lg bg-surface-container-lowest border border-outline-variant text-xs text-on-surface"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-on-surface mb-1">
                          {isFr ? "Règles d'attribution (optionnel)" : "Fund rules (optional)"}
                        </label>
                        <textarea
                          rows={2}
                          value={emergencyFundRules}
                          onChange={(e) => setEmergencyFundRules(e.target.value)}
                          placeholder={
                            isFr
                              ? "Ex: Décaissement en cas d'hospitalisation ou d'événement..."
                              : "Ex: Payout rules for emergencies..."
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant text-xs text-on-surface resize-none"
                        />
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>

            {/* Bloc 3 : Fonctionnalités de la cotisation */}
            {featureToggleActions.length > 0 && (
              <section className="bg-surface-container-lowest rounded-xl border border-outline-variant/60 p-4 space-y-2">
                <div className="flex items-center gap-2 pb-1">
                  <span className="material-symbols-outlined text-emerald-800 text-[20px]">tune</span>
                  <h3 className="text-[14px] font-semibold text-on-surface">
                    {isFr ? "Fonctionnalités de la cotisation" : "Cotisation Features"}
                  </h3>
                </div>

                <div className="divide-y divide-outline-variant/40">
                  {featureToggleActions.map((act) => {
                    const checked = selectedActions.includes(act.key);
                    return (
                      <div key={act.key} className="flex items-center justify-between gap-3 py-2.5">
                        <span className="text-[14px] text-on-surface">{act.label}</span>
                        <ToggleSwitch
                          checked={checked}
                          onChange={() => toggleSelectedAction(act.key)}
                          ariaLabel={act.label}
                        />
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
          </>
        )}

        {/* ═══════════════ ÉTAPE 4/4 : RÉCAPITULATIF & VALIDATION ═══════════════ */}
        {step === 4 && (
          <>
            {/* 1. Carte Récapitulatif de votre cotisation */}
            <section
              aria-labelledby="recap-heading"
              className="bg-surface-container-lowest rounded-xl border border-outline-variant p-4"
            >
              <div className="flex items-center justify-between mb-3">
                <h2 id="recap-heading" className="text-[14px] font-semibold text-on-surface-variant">
                  {isFr ? "Récapitulatif de votre cotisation" : "Cotisation Summary"}
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setStepError(null);
                    setStep(1);
                  }}
                  className="inline-flex items-center gap-1 text-[12px] font-medium text-emerald-800 hover:opacity-80 transition-opacity cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[16px]">edit</span>
                  <span>{isFr ? "Modifier" : "Edit"}</span>
                </button>
              </div>

              {/* Titre + Badge */}
              <div className="pb-3 border-b border-surface-container-high">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-[18px] leading-[24px] font-semibold text-on-surface">
                    {title.trim() || (isFr ? "Ma cotisation privée" : "My private cotisation")}
                  </h3>
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-900 text-[11px] font-semibold">
                    {getCadenceBadgeLabel(type, lang)}
                  </span>
                </div>
              </div>

              {/* Lignes clés */}
              <dl className="divide-y divide-surface-container-high pt-0.5">
                <div className="flex items-center justify-between py-2.5 gap-2">
                  <dt className="text-[14px] text-on-surface-variant">{isFr ? "Rôle" : "Role"}</dt>
                  <dd className="text-[14px] font-semibold text-on-surface text-right">
                    {creatorParticipates
                      ? isFr
                        ? "Gestionnaire & Membre"
                        : "Manager & Member"
                      : isFr
                        ? "Gestionnaire uniquement"
                        : "Manager only"}
                  </dd>
                </div>

                <div className="flex items-center justify-between py-2.5 gap-2">
                  <dt className="text-[14px] text-on-surface-variant">
                    {isFr ? "Pays & Monnaie" : "Country & Currency"}
                  </dt>
                  <dd className="text-[14px] font-semibold text-on-surface text-right">
                    {countryInfo.flag} {countryInfo.label} • {currencyInfo.label}
                  </dd>
                </div>

                <div className="flex items-center justify-between py-2.5 gap-2">
                  <dt className="text-[14px] text-on-surface-variant">{isFr ? "Démarrage" : "Start date"}</dt>
                  <dd className="text-[14px] font-semibold text-on-surface text-right">
                    {formatDateShortFr(startDate)}
                  </dd>
                </div>

                <div className="flex items-center justify-between py-2.5 gap-2">
                  <dt className="text-[14px] text-on-surface-variant">{isFr ? "Mise" : "Contribution"}</dt>
                  <dd className="text-[14px] font-semibold text-emerald-800 text-right">
                    {formatNumberSpaced(parsedUnitAmount)} {currencyShort} × {parsedSlotsCount}{" "}
                    {isFr ? "places" : "slots"}
                  </dd>
                </div>

                {Number(feeInput) > 0 && (
                  <div className="flex items-center justify-between py-2.5 gap-2">
                    <dt className="text-[14px] text-on-surface-variant">
                      {isFr ? "Frais additionnels" : "Extra fees"}
                    </dt>
                    <dd className="text-[14px] font-semibold text-on-surface text-right">
                      {formatNumberSpaced(Number(feeInput))} {currencyShort}
                    </dd>
                  </div>
                )}

                <div className="flex items-center justify-between py-2.5 gap-2">
                  <dt className="text-[14px] text-on-surface-variant">{isFr ? "Amende" : "Late fine"}</dt>
                  <dd className="text-[14px] font-semibold text-on-surface text-right">
                    {selectedActions.includes("allow_fines")
                      ? `${formatNumberSpaced(Number(fineInput || "0"))} ${currencyShort}`
                      : isFr
                        ? "Désactivée"
                        : "Disabled"}
                  </dd>
                </div>

                {emergencyFundEnabled && (
                  <div className="flex items-center justify-between py-2.5 gap-2">
                    <dt className="text-[14px] text-on-surface-variant">
                      {isFr ? "Caisse de secours" : "Emergency fund"}
                    </dt>
                    <dd className="text-[14px] font-semibold text-on-surface text-right">
                      {formatNumberSpaced(parseInt(emergencyFundMinAmount || "1000", 10))} {currencyShort} min
                    </dd>
                  </div>
                )}

                <div className="flex items-center justify-between pt-2.5 pb-0.5 gap-2">
                  <dt className="text-[14px] text-on-surface-variant">{isFr ? "Garant" : "Guarantor"}</dt>
                  <dd className="inline-flex items-center gap-1 text-[14px] font-semibold text-emerald-800 text-right">
                    <span className="material-symbols-outlined text-[16px]">verified_user</span>
                    <span>{selectedGuarantor?.name || (isFr ? "Désigné" : "Designated")}</span>
                  </dd>
                </div>
              </dl>
            </section>

            {/* 2. Encadré Règlement officiel */}
            <section
              aria-labelledby="rules-heading"
              className="rounded-xl border border-amber-300 bg-amber-50 p-4"
            >
              <div className="flex items-start gap-2.5 mb-2">
                <span className="material-symbols-outlined text-amber-800 text-[20px] shrink-0 mt-0.5">
                  gavel
                </span>
                <h2 id="rules-heading" className="text-[14px] font-semibold text-amber-950">
                  {isFr
                    ? "Règlement officiel des cotisations privées — DIVA Asso"
                    : "Official Private Cotisation Rules — DIVA Asso"}
                </h2>
              </div>

              <div className="rules-scroll max-h-36 overflow-y-auto pr-2 text-[12px] text-amber-900 leading-relaxed whitespace-pre-wrap">
                {privateRulesContent}
              </div>
            </section>

            {/* 3. Case à cocher obligatoire */}
            <section
              className={`bg-surface-container-lowest rounded-xl border p-4 ${
                fieldErrors.rulesAccepted ? "border-red-500" : "border-outline-variant"
              }`}
            >
              <label className="flex items-start gap-3 cursor-pointer select-none" htmlFor="accept-rules">
                <input
                  id="accept-rules"
                  type="checkbox"
                  checked={rulesAccepted}
                  onChange={(e) => {
                    setRulesAccepted(e.target.checked);
                    clearFieldError("rulesAccepted");
                  }}
                  className="mt-0.5 h-5 w-5 rounded border-outline accent-[#064e3b] cursor-pointer shrink-0"
                />
                <span className="text-[12px] text-on-surface leading-relaxed">
                  {isFr
                    ? "J'ai lu et j'accepte intégralement les règles des cotisations privées DIVA Asso. Je comprends que ma cotisation doit être validée par DIVA Asso avant activation du lien d'invitation."
                    : "I have read and accept all DIVA Asso private cotisation rules. I understand my cotisation must be validated by DIVA Asso before activation of the invite link."}
                </span>
              </label>
              {fieldErrors.rulesAccepted && (
                <p className="text-[11px] font-semibold text-red-600 mt-1.5">{fieldErrors.rulesAccepted}</p>
              )}
            </section>
          </>
        )}
      </main>

      {/* Fixed Bottom Action Bar */}
      <footer className="fixed bottom-0 left-0 right-0 z-50 bg-surface-container-lowest shadow-[0_-2px_10px_rgba(15,23,42,0.06)]">
        <div className="max-w-md mx-auto px-4 py-3 flex items-center gap-3">
          {step === 1 ? (
            <button
              type="button"
              onClick={handleNext}
              className="w-full min-h-[44px] px-4 py-2.5 rounded-lg bg-[#064e3b] hover:bg-[#003527] text-white text-[14px] font-medium flex items-center justify-center gap-2 active:scale-[0.98] transition-all cursor-pointer"
            >
              <span>{isFr ? "Continuer (1/4)" : "Continue (1/4)"}</span>
              <span className="material-symbols-outlined text-[18px]">arrow_forward</span>
            </button>
          ) : step === 2 || step === 3 ? (
            <>
              <button
                type="button"
                onClick={handleBack}
                className="flex-1 h-[44px] px-4 rounded-lg border border-outline-variant bg-surface-container-lowest text-on-surface text-[14px] font-medium hover:bg-surface-container-low active:scale-[0.98] transition-all flex items-center justify-center cursor-pointer"
              >
                {isFr ? "← Précédent" : "← Previous"}
              </button>
              <button
                type="button"
                onClick={handleNext}
                className="flex-[1.45] h-[44px] px-4 rounded-lg bg-[#064e3b] hover:bg-[#003527] text-white text-[14px] font-medium active:scale-[0.98] transition-all flex items-center justify-center shadow-sm cursor-pointer"
              >
                {isFr ? `Continuer (${step}/4) →` : `Continue (${step}/4) →`}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={handleBack}
                className="h-11 px-4 rounded-lg border border-outline-variant bg-surface-container-lowest text-on-surface text-[14px] font-medium hover:bg-surface-container-low active:scale-[0.98] transition-all shrink-0 cursor-pointer"
              >
                {isFr ? "← Précédent" : "← Previous"}
              </button>
              <button
                type="button"
                disabled={!rulesAccepted || creating}
                onClick={handleSubmit}
                className={`flex-1 h-11 px-4 rounded-lg bg-[#064e3b] text-white text-[14px] font-medium inline-flex items-center justify-center gap-2 transition-all ${
                  !rulesAccepted || creating
                    ? "opacity-50 cursor-not-allowed"
                    : "hover:bg-[#003527] active:scale-[0.98] cursor-pointer"
                }`}
              >
                {creating ? (
                  <LoadingSpinner />
                ) : (
                  <span className="material-symbols-outlined text-[18px]">send</span>
                )}
                <span>{isFr ? "Soumettre pour validation" : "Submit for validation"}</span>
              </button>
            </>
          )}
        </div>
      </footer>
    </div>
  );
}
