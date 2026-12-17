"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { translate, translateIfKnown, type Lang, type TranslationKey } from "@/lib/i18n/translations";
import { parseJsonOrThrow, friendlyErrorMessage } from "@/lib/api-error";
import { compressImage, formatImageSize, ImageTooLargeError, MAX_OUTPUT_BYTES } from "@/lib/compress-image";
import { SelfieCameraModal } from "@/components/selfie-camera-modal";
import { KycPendingConfirmationCard } from "./kyc-pending-card";

const FIELD_LABEL_KEY: Record<string, TranslationKey> = {
  selfieImage: "selfiePhotoLabel",
  documentImage: "documentTypeCni",
};

interface ReferrerResult {
  id: string;
  name: string;
  maskedEmail: string;
  sessionLabel: string | null;
  image: string | null;
}

export function KycModal({
  tontineSessionId,
  onClose,
  lang,
}: {
  tontineSessionId: string;
  onClose: () => void;
  lang: Lang;
}) {
  const router = useRouter();
  const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string>) => translate(lang, key, vars);
  const isFr = lang === "fr";

  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Form Fields
  const [applicantFullName, setApplicantFullName] = useState("");
  const [referrerQuery, setReferrerQuery] = useState("");
  const [selectedReferrer, setSelectedReferrer] = useState<ReferrerResult | null>(null);
  const [referrerSearchResults, setReferrerSearchResults] = useState<ReferrerResult[]>([]);
  const [isSearchingReferrer, setIsSearchingReferrer] = useState(false);
  const [showReferrerDropdown, setShowReferrerDropdown] = useState(false);
  const [referrerSearchError, setReferrerSearchError] = useState<string | null>(null);

  const [residenceCity, setResidenceCity] = useState("");
  const [residenceNeighborhood, setResidenceNeighborhood] = useState("");

  // Geolocation
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [geoStatus, setGeoStatus] = useState<"idle" | "locating" | "success" | "error">("idle");
  const [geoError, setGeoError] = useState<string | null>(null);

  // Photos (Minimum 2 required) — store object URL alongside File to avoid effect-driven setState
  type PhotoSelection = { file: File; previewUrl: string } | null;
  const [selfieSelection, setSelfieSelection] = useState<PhotoSelection>(null);
  const [cniFrontSelection, setCniFrontSelection] = useState<PhotoSelection>(null);
  const [cniBackSelection, setCniBackSelection] = useState<PhotoSelection>(null);

  const selfieFile = selfieSelection?.file ?? null;
  const selfiePreviewUrl = selfieSelection?.previewUrl ?? null;
  const cniFrontFile = cniFrontSelection?.file ?? null;
  const cniFrontPreviewUrl = cniFrontSelection?.previewUrl ?? null;
  const cniBackFile = cniBackSelection?.file ?? null;
  const cniBackPreviewUrl = cniBackSelection?.previewUrl ?? null;

  const objectUrlsRef = useRef<{ selfie: string | null; cniFront: string | null; cniBack: string | null }>({
    selfie: null,
    cniFront: null,
    cniBack: null,
  });

  function updatePhotoSlot(slot: "selfie" | "cniFront" | "cniBack", file: File | null) {
    const prevUrl = objectUrlsRef.current[slot];
    if (prevUrl) {
      URL.revokeObjectURL(prevUrl);
      objectUrlsRef.current[slot] = null;
    }
    const nextSelection = file ? { file, previewUrl: URL.createObjectURL(file) } : null;
    if (nextSelection) {
      objectUrlsRef.current[slot] = nextSelection.previewUrl;
    }
    if (slot === "selfie") setSelfieSelection(nextSelection);
    else if (slot === "cniFront") setCniFrontSelection(nextSelection);
    else setCniBackSelection(nextSelection);
  }

  useEffect(() => {
    const urls = objectUrlsRef.current;
    return () => {
      if (urls.selfie) URL.revokeObjectURL(urls.selfie);
      if (urls.cniFront) URL.revokeObjectURL(urls.cniFront);
      if (urls.cniBack) URL.revokeObjectURL(urls.cniBack);
    };
  }, []);

  const [activeCameraTarget, setActiveCameraTarget] = useState<"selfie" | "cniFront" | "cniBack" | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const searchTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const fileInputRefFront = useRef<HTMLInputElement | null>(null);
  const fileInputRefBack = useRef<HTMLInputElement | null>(null);

  function handleReferrerQueryChange(value: string) {
    setReferrerQuery(value);
    setSelectedReferrer(null);
    const trimmed = value.trim();
    if (trimmed.length < 2) {
      setReferrerSearchResults([]);
      setShowReferrerDropdown(false);
      setReferrerSearchError(null);
      setIsSearchingReferrer(false);
      return;
    }
    setIsSearchingReferrer(true);
    setReferrerSearchError(null);
  }

  // Live referrer search debounced (async callback only; state resets happen in event handler)
  useEffect(() => {
    if (selectedReferrer && selectedReferrer.name === referrerQuery) {
      return;
    }

    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
    }

    const trimmed = referrerQuery.trim();
    if (trimmed.length < 2) {
      return;
    }

    searchTimeoutRef.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/members/search-referrer?q=${encodeURIComponent(trimmed)}`);
        if (!res.ok) throw new Error("Search failed");
        const data = (await res.json()) as { results: ReferrerResult[]; found: boolean };

        setReferrerSearchResults(data.results || []);
        setShowReferrerDropdown(true);

        if (!data.found || (data.results && data.results.length === 0)) {
          setReferrerSearchError(
            isFr
              ? "Ce membre n'existe pas. Entrez son email ou son nom complet enregistré sur DIVA Asso."
              : "This member does not exist. Enter their email or full name registered on DIVA Asso.",
          );
        } else {
          setReferrerSearchError(null);
        }
      } catch {
        setReferrerSearchError(
          isFr
            ? "Erreur lors de la recherche du parrain. Veuillez réessayer."
            : "Error searching referrer. Please try again.",
        );
      } finally {
        setIsSearchingReferrer(false);
      }
    }, 300);

    return () => {
      if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);
    };
  }, [referrerQuery, selectedReferrer, isFr]);

  // Location handler
  function handleCaptureLocation() {
    if (!("geolocation" in navigator)) {
      setGeoStatus("error");
      setGeoError(
        isFr
          ? "La géolocalisation n'est pas prise en charge sur cet appareil."
          : "Geolocation is not supported on this device.",
      );
      return;
    }

    setGeoStatus("locating");
    setGeoError(null);

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setGeoStatus("success");
      },
      (err) => {
        setGeoStatus("error");
        setGeoError(
          err.code === err.PERMISSION_DENIED
            ? isFr
              ? "Accès à la position refusé. Veuillez autoriser la localisation dans les paramètres de votre navigateur."
              : "Location access denied. Please allow location access in your browser settings."
            : isFr
              ? "Impossible d'obtenir votre position. Veuillez réessayer."
              : "Could not determine your location. Please try again.",
        );
      },
      { enableHighAccuracy: true, timeout: 12000 },
    );
  }

  // Count uploaded images
  const totalPhotosCount = (selfieFile ? 1 : 0) + (cniFrontFile ? 1 : 0) + (cniBackFile ? 1 : 0);
  const hasMinimumTwoPhotos = totalPhotosCount >= 2;

  const canProceedStep1 = Boolean(
    applicantFullName.trim() &&
      selectedReferrer &&
      !referrerSearchError &&
      residenceCity.trim() &&
      residenceNeighborhood.trim() &&
      coords !== null,
  );

  const canSubmit = Boolean(canProceedStep1 && hasMinimumTwoPhotos);

  function handleContinueStep1() {
    setError(null);
    if (!applicantFullName.trim()) {
      setError(t("applicantFullNameRequired"));
      return;
    }
    if (!selectedReferrer || referrerSearchError) {
      setError(
        isFr
          ? "Veuillez sélectionner dans la liste un membre garant inscrit dans une cotisation DIVA Asso."
          : "Please select a valid guarantor member enrolled in a DIVA Asso cotisation from the list.",
      );
      return;
    }
    if (!residenceCity.trim()) {
      setError(t("residenceCityRequired"));
      return;
    }
    if (!residenceNeighborhood.trim()) {
      setError(t("residenceNeighborhoodRequired"));
      return;
    }
    if (!coords) {
      setError(
        isFr
          ? "Le partage de votre localisation est obligatoire pour rejoindre cette cotisation."
          : "Sharing your location is required to join this cotisation.",
      );
      return;
    }
    setStep(2);
  }

  function translateServerError(key: string, vars?: Record<string, string>): string | undefined {
    const merged = { ...vars };
    if (merged.field && merged.field in FIELD_LABEL_KEY) {
      merged.document = t(FIELD_LABEL_KEY[merged.field]);
    }
    return translateIfKnown(lang, key, merged);
  }

  async function handleSubmit() {
    if (!canSubmit || !selectedReferrer || !coords) return;
    if (!hasMinimumTwoPhotos) {
      setError(
        isFr
          ? "Veuillez fournir au minimum 2 photos : votre photo et votre CNI / récépissé (recto-verso)."
          : "Please provide at least 2 photos: your photo and your ID/receipt (recto-verso).",
      );
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const toCompress: { key: "selfieImage" | "documentImage" | "documentBackImage"; file: File }[] = [];
      if (selfieFile) toCompress.push({ key: "selfieImage", file: selfieFile });
      if (cniFrontFile) toCompress.push({ key: "documentImage", file: cniFrontFile });
      if (cniBackFile) toCompress.push({ key: "documentBackImage", file: cniBackFile });

      const compressed = await Promise.allSettled(toCompress.map(({ file }) => compressImage(file)));
      const failedIndex = compressed.findIndex((r) => r.status === "rejected");
      if (failedIndex !== -1) {
        const reason = (compressed[failedIndex] as PromiseRejectedResult).reason;
        const size = reason instanceof ImageTooLargeError ? formatImageSize(reason.sizeBytes) : "?";
        setError(t("kycCompressionFailed", { document: "photo", size, max: formatImageSize(MAX_OUTPUT_BYTES) }));
        setSubmitting(false);
        return;
      }

      const formData = new FormData();
      formData.append("documentType", cniBackFile ? "CNI" : "RECEPISSE");

      toCompress.forEach(({ key }, idx) => {
        const blob = (compressed[idx] as PromiseFulfilledResult<Blob>).value;
        formData.append(key, blob, `${key}.jpg`);
      });

      formData.append("applicantFullName", applicantFullName.trim());
      formData.append("referrerName", selectedReferrer.name);
      formData.append("referrerUserId", selectedReferrer.id);
      formData.append("referrerPhone", "000000000");
      formData.append("residenceCity", residenceCity.trim());
      formData.append("residenceNeighborhood", residenceNeighborhood.trim());
      formData.append("latitude", String(coords.lat));
      formData.append("longitude", String(coords.lng));

      const res = await fetch(`/api/sessions/${tontineSessionId}/kyc`, {
        method: "POST",
        body: formData,
      });

      await parseJsonOrThrow(res, t("couldNotSubmitDocuments"));
      setSubmitting(false);
      setStep(3);
    } catch (err) {
      setError(friendlyErrorMessage(err, t("couldNotSubmitDocuments"), translateServerError));
      setSubmitting(false);
    }
  }

  function handleCloseFinal() {
    if (step === 3) {
      router.refresh();
    }
    onClose();
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center sm:p-4 bg-black/60 backdrop-blur-xs">
      <div className="w-full sm:max-w-lg bg-surface sm:rounded-2xl rounded-t-2xl shadow-2xl h-[92dvh] sm:h-auto sm:max-h-[92vh] flex flex-col overflow-hidden text-left border border-outline-variant/40">
        {step === 3 ? (
          <>
            {/* Screen 3: Confirmation Header */}
            <div className="flex-shrink-0 px-4 py-3 flex items-center justify-end bg-surface-container-lowest">
              <button
                type="button"
                onClick={handleCloseFinal}
                aria-label={t("close")}
                className="w-8 h-8 rounded-full text-on-surface-variant hover:bg-surface-container-low flex items-center justify-center transition-colors"
              >
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>

            {/* Screen 3: Confirmation Body */}
            <div className="flex-1 overflow-y-auto px-5 pb-6 pt-1 bg-surface-container-lowest">
              <KycPendingConfirmationCard
                lang={lang}
                body={
                  isFr
                    ? "Votre dossier de vérification d'identité a bien été transmis à l'équipe DIVA Asso pour examen."
                    : "Your identity verification dossier has been sent to the DIVA Asso team for review."
                }
                onNavigate={handleCloseFinal}
              />
            </div>
          </>
        ) : (
          <>
            {/* Sticky Header for Steps 1 & 2 */}
            <div className="flex-shrink-0 bg-surface-container-lowest border-b border-outline-variant/40">
              <div className="px-4 py-3 sm:px-5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  {step === 2 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setStep(1);
                      }}
                      disabled={submitting}
                      aria-label={isFr ? "Retour à l'étape 1" : "Back to step 1"}
                      className="w-9 h-9 rounded-xl bg-surface-container-low border border-outline-variant/60 flex items-center justify-center text-primary hover:bg-surface-variant/60 transition-colors shrink-0"
                    >
                      <span className="material-symbols-outlined text-[20px]">arrow_back</span>
                    </button>
                  ) : (
                    <div className="w-9 h-9 rounded-xl bg-emerald-100/90 text-[#064e3b] flex items-center justify-center shrink-0">
                      <span
                        className="material-symbols-outlined text-[20px]"
                        style={{ fontVariationSettings: "'FILL' 1" }}
                      >
                        verified_user
                      </span>
                    </div>
                  )}

                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-left text-sm sm:text-base text-primary font-extrabold tracking-tight truncate">
                        {t("identityVerification")}
                      </h2>
                      <span className="px-2 py-0.5 rounded-full bg-surface-container-low border border-outline-variant/70 text-[10px] font-bold text-primary shrink-0">
                        {isFr ? `Étape ${step}/2` : `Step ${step}/2`}
                      </span>
                    </div>
                    <p className="text-left text-[11px] text-on-surface-variant truncate">
                      {isFr
                        ? "Vérification sécurisée pour rejoindre cette cotisation"
                        : "Secure verification to join this cotisation"}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleCloseFinal}
                  disabled={submitting}
                  aria-label={t("close")}
                  className="w-8 h-8 rounded-full text-on-surface-variant hover:bg-surface-container-low flex items-center justify-center transition-colors shrink-0"
                >
                  <span className="material-symbols-outlined text-[19px]">close</span>
                </button>
              </div>

              {/* 2-segment Progress Bar */}
              <div className="grid grid-cols-2 gap-2 px-4 sm:px-5 pb-3">
                <div className="h-1.5 rounded-full bg-[#064e3b] dark:bg-emerald-500 transition-colors" />
                <div
                  className={`h-1.5 rounded-full transition-colors ${
                    step === 2 ? "bg-[#064e3b] dark:bg-emerald-500" : "bg-surface-variant"
                  }`}
                />
              </div>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto px-4 py-3.5 sm:px-5 space-y-3 bg-surface">
              {step === 1 ? (
                <>
                  {/* 1. Full Name Card */}
                  <div className="rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-3.5 space-y-1.5 shadow-2xs">
                    <label
                      htmlFor="applicant-full-name"
                      className="text-left block text-xs font-bold text-primary"
                    >
                      {t("applicantFullNameLabel")} <span className="text-error">*</span>
                    </label>
                    <input
                      id="applicant-full-name"
                      type="text"
                      required
                      value={applicantFullName}
                      onChange={(e) => setApplicantFullName(e.target.value)}
                      placeholder={t("applicantFullNamePlaceholder")}
                      className="w-full border border-outline-variant rounded-xl bg-surface px-3 py-2 text-xs sm:text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary transition-all"
                    />
                  </div>

                  {/* 2. Guarantor / Referrer Card */}
                  <div className="relative rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-3.5 space-y-1.5 shadow-2xs">
                    <label
                      htmlFor="referrer-search-input"
                      className="text-left block text-xs font-bold text-primary leading-snug"
                    >
                      {t("referrerNameLabel")} <span className="text-error">*</span>
                    </label>
                    <div className="relative">
                      <input
                        id="referrer-search-input"
                        type="text"
                        required
                        value={referrerQuery}
                        onChange={(e) => handleReferrerQueryChange(e.target.value)}
                        placeholder={isFr ? "Tapez le nom ou l'email du membre..." : "Type member name or email..."}
                        className={`w-full border rounded-xl bg-surface px-3 py-2 pr-9 text-xs sm:text-sm text-on-surface focus:outline-none focus:ring-2 ${
                          selectedReferrer
                            ? "border-emerald-500 bg-emerald-50/40 text-emerald-900 focus:ring-emerald-500/20"
                            : referrerSearchError
                              ? "border-red-500 bg-red-50/30 focus:ring-red-500/20"
                              : "border-outline-variant focus:ring-primary/25 focus:border-primary"
                        }`}
                      />
                      <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center">
                        {isSearchingReferrer ? (
                          <div className="w-4 h-4 border-2 border-primary/20 border-t-primary rounded-full animate-spin" />
                        ) : selectedReferrer ? (
                          <span className="material-symbols-outlined text-emerald-600 text-[19px]">check_circle</span>
                        ) : (
                          <span className="material-symbols-outlined text-outline text-[19px]">search</span>
                        )}
                      </div>
                    </div>

                    {referrerSearchError && (
                      <p className="text-[11px] text-red-600 font-medium leading-tight">{referrerSearchError}</p>
                    )}

                    {!selectedReferrer && !referrerSearchError && referrerQuery.trim().length >= 2 && referrerSearchResults.length > 0 && (
                      <p className="text-[11px] text-on-surface-variant font-medium">
                        {isFr
                          ? "Cliquez sur le membre correspondant dans la liste ci-dessous."
                          : "Click the matching member from the list below."}
                      </p>
                    )}

                    {selectedReferrer && (
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-300 text-emerald-800 text-[11px] font-semibold">
                        <span className="material-symbols-outlined text-[14px]">verified</span>
                        <span>
                          {selectedReferrer.name}{" "}
                          {selectedReferrer.maskedEmail ? `(${selectedReferrer.maskedEmail})` : ""} —{" "}
                          {isFr ? "Membre validé" : "Verified Member"}
                        </span>
                      </div>
                    )}

                    {showReferrerDropdown && referrerSearchResults.length > 0 && !selectedReferrer && (
                      <div className="absolute z-30 left-3.5 right-3.5 top-full mt-1 bg-surface-container-lowest border border-outline-variant rounded-xl shadow-lg max-h-48 overflow-y-auto divide-y divide-outline-variant/40">
                        <div className="px-3 py-1.5 text-[10px] uppercase font-bold text-on-surface-variant bg-surface-container-low">
                          {isFr ? "Membres DIVA Asso trouvés :" : "Matching members found:"}
                        </div>
                        {referrerSearchResults.map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => {
                              setSelectedReferrer(m);
                              setReferrerQuery(m.name);
                              setShowReferrerDropdown(false);
                              setReferrerSearchError(null);
                            }}
                            className="w-full text-left px-3 py-2.5 hover:bg-emerald-50/70 transition-colors flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-on-surface truncate">{m.name}</p>
                              <p className="text-[10px] text-on-surface-variant truncate">
                                {m.maskedEmail} {m.sessionLabel ? `• ${m.sessionLabel}` : ""}
                              </p>
                            </div>
                            <span className="text-[10px] font-semibold text-primary bg-primary/10 px-2.5 py-0.5 rounded-full flex-shrink-0">
                              {isFr ? "Sélectionner" : "Select"}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 3. City & Neighborhood 2-column Grid */}
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-3 space-y-1.5 shadow-2xs">
                      <label htmlFor="residence-city" className="text-left block text-xs font-bold text-primary">
                        {t("residenceCityLabel")} <span className="text-error">*</span>
                      </label>
                      <input
                        id="residence-city"
                        type="text"
                        required
                        value={residenceCity}
                        onChange={(e) => setResidenceCity(e.target.value)}
                        placeholder={t("residenceCityPlaceholder")}
                        className="w-full border border-outline-variant rounded-xl bg-surface px-2.5 py-2 text-xs sm:text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary"
                      />
                    </div>
                    <div className="rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-3 space-y-1.5 shadow-2xs">
                      <label
                        htmlFor="residence-neighborhood"
                        className="text-left block text-xs font-bold text-primary"
                      >
                        {t("residenceNeighborhoodLabel")} <span className="text-error">*</span>
                      </label>
                      <input
                        id="residence-neighborhood"
                        type="text"
                        required
                        value={residenceNeighborhood}
                        onChange={(e) => setResidenceNeighborhood(e.target.value)}
                        placeholder={t("residenceNeighborhoodPlaceholder")}
                        className="w-full border border-outline-variant rounded-xl bg-surface px-2.5 py-2 text-xs sm:text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary"
                      />
                    </div>
                  </div>

                  {/* 4. Mandatory GPS Location Card */}
                  <div className="rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-3.5 shadow-2xs">
                    <div className="flex items-center justify-between gap-2.5">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-lg bg-emerald-50 text-[#064e3b] flex items-center justify-center shrink-0 mt-0.5">
                          <span className="material-symbols-outlined text-[18px]">location_on</span>
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-primary">
                            {isFr ? "Localisation géographique" : "Geolocation Position"}{" "}
                            <span className="text-error">*</span>
                          </p>
                          <p className="text-[11px] text-on-surface-variant leading-snug">
                            {isFr
                              ? "Obligatoire : enregistrée pour la vérification du profil"
                              : "Mandatory: recorded for profile verification"}
                          </p>
                        </div>
                      </div>

                      {coords ? (
                        <button
                          type="button"
                          onClick={handleCaptureLocation}
                          title={isFr ? "Actualiser la position GPS" : "Refresh GPS location"}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-emerald-50 border border-emerald-300 text-emerald-800 text-[11px] font-bold shrink-0 hover:opacity-90 transition-opacity"
                        >
                          <span className="material-symbols-outlined text-[14px]">check_circle</span>
                          <span>{isFr ? "Partagée" : "Shared"}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={handleCaptureLocation}
                          disabled={geoStatus === "locating"}
                          className="px-3 py-1.5 rounded-xl bg-[#064e3b] hover:bg-primary text-white text-[11px] font-bold flex items-center gap-1 active:scale-95 transition-all shadow-xs shrink-0"
                        >
                          {geoStatus === "locating" ? (
                            <>
                              <div className="w-3 h-3 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                              <span>{isFr ? "Capture..." : "Locating..."}</span>
                            </>
                          ) : (
                            <>
                              <span className="material-symbols-outlined text-[14px]">my_location</span>
                              <span>{isFr ? "Partager ma position" : "Share Position"}</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>

                    {coords && (
                      <p className="text-[11px] text-emerald-800 mt-2 pl-10 font-mono">
                        GPS : {coords.lat.toFixed(5)}, {coords.lng.toFixed(5)}
                      </p>
                    )}

                    {geoError && (
                      <p className="text-[11px] text-red-600 mt-2 font-medium leading-tight">{geoError}</p>
                    )}
                  </div>
                </>
              ) : (
                <>
                  {/* Step 2: Documents & Selfie Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-xs sm:text-sm font-extrabold text-primary leading-snug">
                        {isFr
                          ? "Votre photo & CNI / Récépissé recto-verso"
                          : "Your photo & ID / receipt recto-verso"}{" "}
                        <span className="text-error">*</span>
                      </p>
                      <p className="text-[11px] text-on-surface-variant mt-0.5">
                        {isFr
                          ? "Minimum 2 photos requises : votre photo + CNI recto"
                          : "Minimum 2 photos required: your selfie + ID front"}
                      </p>
                    </div>
                    <span
                      className={`text-[11px] font-bold px-2.5 py-1 rounded-full border shrink-0 ${
                        hasMinimumTwoPhotos
                          ? "bg-emerald-50 text-emerald-800 border-emerald-300"
                          : "bg-amber-50 text-amber-800 border-amber-300"
                      }`}
                    >
                      {totalPhotosCount} / min. 2
                    </span>
                  </div>

                  {/* Card 1: Selfie */}
                  <div className="rounded-2xl border border-outline-variant/60 bg-surface-container-lowest p-3.5 space-y-2.5 shadow-2xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-primary">
                        1. {isFr ? "Votre Photo (Selfie)" : "Your Photo (Selfie)"}
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                          selfieFile
                            ? "bg-emerald-50 text-emerald-800 border-emerald-300"
                            : "bg-amber-50 text-amber-800 border-amber-200"
                        }`}
                      >
                        {selfieFile ? (isFr ? "Ajoutée ✓" : "Added ✓") : isFr ? "Requis" : "Required"}
                      </span>
                    </div>

                    {selfiePreviewUrl ? (
                      <div className="relative w-full h-28 rounded-xl overflow-hidden border border-emerald-400">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={selfiePreviewUrl} alt="Selfie" className="w-full h-full object-cover" />
                        <button
                          type="button"
                          onClick={() => updatePhotoSlot("selfie", null)}
                          aria-label={isFr ? "Supprimer la photo" : "Remove photo"}
                          className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black/80"
                        >
                          <span className="material-symbols-outlined text-[15px]">delete</span>
                        </button>
                      </div>
                    ) : (
                      <div className="w-full h-24 rounded-xl border-2 border-dashed border-outline-variant bg-surface-container-low/60 flex flex-col items-center justify-center gap-1 text-on-surface-variant">
                        <span className="material-symbols-outlined text-[24px] text-outline">person</span>
                        <span className="text-[11px] font-medium">
                          {isFr ? "Photo nette" : "Clear photo"}
                        </span>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => setActiveCameraTarget("selfie")}
                      className="w-full py-2.5 rounded-xl bg-[#064e3b] hover:bg-primary text-white text-xs font-bold flex items-center justify-center gap-1.5 active:scale-[0.99] transition-all"
                    >
                      <span className="material-symbols-outlined text-[16px]">photo_camera</span>
                      <span>
                        {selfieFile ? (isFr ? "Reprendre la photo" : "Retake photo") : isFr ? "Prendre" : "Take"}
                      </span>
                    </button>
                  </div>

                  {/* Card 2: CNI / Récépissé Recto */}
                  <div className="rounded-2xl border border-outline-variant/60 bg-surface-container-lowest p-3.5 space-y-2.5 shadow-2xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-primary">
                        2. {isFr ? "CNI / Récépissé (Recto)" : "ID / Receipt (Front)"}
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                          cniFrontFile
                            ? "bg-emerald-50 text-emerald-800 border-emerald-300"
                            : "bg-amber-50 text-amber-800 border-amber-200"
                        }`}
                      >
                        {cniFrontFile ? (isFr ? "Ajoutée ✓" : "Added ✓") : isFr ? "Requis" : "Required"}
                      </span>
                    </div>

                    {cniFrontPreviewUrl ? (
                      <div className="relative w-full h-28 rounded-xl overflow-hidden border border-emerald-400">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={cniFrontPreviewUrl} alt="CNI Recto" className="w-full h-full object-cover" />
                        <button
                          type="button"
                          onClick={() => updatePhotoSlot("cniFront", null)}
                          aria-label={isFr ? "Supprimer le recto" : "Remove front ID"}
                          className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black/80"
                        >
                          <span className="material-symbols-outlined text-[15px]">delete</span>
                        </button>
                      </div>
                    ) : (
                      <div className="w-full h-24 rounded-xl border-2 border-dashed border-outline-variant bg-surface-container-low/60 flex flex-col items-center justify-center gap-1 text-on-surface-variant">
                        <span className="material-symbols-outlined text-[24px] text-outline">badge</span>
                        <span className="text-[11px] font-medium">
                          {isFr ? "Recto officiel" : "Official front side"}
                        </span>
                      </div>
                    )}

                    <input
                      ref={fileInputRefFront}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) updatePhotoSlot("cniFront", file);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRefFront.current?.click()}
                      className="w-full py-2.5 rounded-xl bg-[#064e3b] hover:bg-primary text-white text-xs font-bold flex items-center justify-center gap-1.5 active:scale-[0.99] transition-all"
                    >
                      <span className="material-symbols-outlined text-[16px]">upload</span>
                      <span>
                        {cniFrontFile ? (isFr ? "Changer le fichier" : "Change file") : isFr ? "Ajouter" : "Add"}
                      </span>
                    </button>
                  </div>

                  {/* Card 3: CNI Verso (Optional) */}
                  <div className="rounded-2xl border border-outline-variant/60 bg-surface-container-lowest p-3.5 space-y-2.5 shadow-2xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-primary">
                        3. {isFr ? "CNI (Verso)" : "ID (Back)"}
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                          cniBackFile
                            ? "bg-emerald-50 text-emerald-800 border-emerald-300"
                            : "bg-surface-container-low text-on-surface-variant border-outline-variant/60"
                        }`}
                      >
                        {cniBackFile ? (isFr ? "Ajoutée ✓" : "Added ✓") : isFr ? "Optionnel" : "Optional"}
                      </span>
                    </div>

                    {cniBackPreviewUrl ? (
                      <div className="relative w-full h-28 rounded-xl overflow-hidden border border-emerald-400">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={cniBackPreviewUrl} alt="CNI Verso" className="w-full h-full object-cover" />
                        <button
                          type="button"
                          onClick={() => updatePhotoSlot("cniBack", null)}
                          aria-label={isFr ? "Supprimer le verso" : "Remove back ID"}
                          className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black/80"
                        >
                          <span className="material-symbols-outlined text-[15px]">delete</span>
                        </button>
                      </div>
                    ) : (
                      <div className="w-full h-24 rounded-xl border-2 border-dashed border-outline-variant bg-surface-container-low/60 flex flex-col items-center justify-center gap-1 text-on-surface-variant">
                        <span className="material-symbols-outlined text-[24px] text-outline">crop_free</span>
                        <span className="text-[11px] font-medium">
                          {isFr ? "Verso CNI" : "ID back side"}
                        </span>
                      </div>
                    )}

                    <input
                      ref={fileInputRefBack}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) updatePhotoSlot("cniBack", file);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRefBack.current?.click()}
                      className="w-full py-2.5 rounded-xl bg-surface-container-low hover:bg-surface-variant/60 border border-outline-variant text-on-surface text-xs font-bold flex items-center justify-center gap-1.5 active:scale-[0.99] transition-all"
                    >
                      <span className="material-symbols-outlined text-[16px]">upload</span>
                      <span>
                        {cniBackFile ? (isFr ? "Changer le fichier" : "Change file") : isFr ? "Ajouter" : "Add"}
                      </span>
                    </button>
                  </div>
                </>
              )}
            </div>

            {/* Fixed Bottom Action Bar */}
            <div className="flex-shrink-0 px-4 py-3 sm:px-5 border-t border-outline-variant/40 bg-surface-container-lowest space-y-2">
              {error && <p className="text-xs text-error font-semibold">{error}</p>}

              {step === 2 && !hasMinimumTwoPhotos && !error && (
                <p className="text-[11px] text-amber-800 font-semibold flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[15px]">warning</span>
                  <span>
                    {isFr
                      ? "Veuillez charger au minimum 2 photos (votre photo + CNI recto) pour soumettre."
                      : "Please upload at least 2 photos (your photo + ID front) to submit."}
                  </span>
                </p>
              )}

              {step === 1 ? (
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={handleCloseFinal}
                    className="flex-1 py-2.5 rounded-xl border border-outline-variant text-on-surface-variant text-xs sm:text-sm font-semibold hover:bg-surface-container-low transition-all"
                  >
                    {t("cancel")}
                  </button>
                  <button
                    type="button"
                    onClick={handleContinueStep1}
                    disabled={!canProceedStep1}
                    className="flex-[1.5] py-2.5 rounded-xl bg-[#064e3b] hover:bg-primary text-white text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 active:scale-[0.99] transition-all shadow-sm disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <span>{isFr ? "Continuer (1/2)" : "Continue (1/2)"}</span>
                    <span className="material-symbols-outlined text-[17px]">arrow_forward</span>
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setStep(1);
                    }}
                    disabled={submitting}
                    className="flex-1 py-2.5 rounded-xl border border-outline-variant text-on-surface-variant text-xs sm:text-sm font-semibold hover:bg-surface-container-low transition-all flex items-center justify-center gap-1 disabled:opacity-60"
                  >
                    <span className="material-symbols-outlined text-[16px]">arrow_back</span>
                    <span>{isFr ? "Précédent" : "Previous"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleSubmit}
                    disabled={submitting || !canSubmit}
                    className="flex-[1.5] py-2.5 rounded-xl bg-[#064e3b] hover:bg-primary text-white text-xs sm:text-sm font-bold active:scale-[0.99] transition-all shadow-sm disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    {submitting
                      ? t("submittingEllipsis")
                      : isFr
                        ? "Soumettre pour examen"
                        : "Submit for review"}
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Camera Capture Modal */}
      {activeCameraTarget && (
        <SelfieCameraModal
          isOpen={true}
          onClose={() => setActiveCameraTarget(null)}
          onPhotoSelected={(file) => {
            updatePhotoSlot(activeCameraTarget, file);
            setActiveCameraTarget(null);
          }}
          lang={lang}
        />
      )}
    </div>
  );
}
