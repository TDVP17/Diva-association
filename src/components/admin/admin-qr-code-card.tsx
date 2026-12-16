"use client";

import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import type { Lang } from "@/lib/i18n/translations";

const DEFAULT_QR_URL = "https://divaasso.com";

export function AdminQrCodeButton({ lang }: { lang: Lang }) {
  const [open, setOpen] = useState(false);
  const [targetUrl, setTargetUrl] = useState(DEFAULT_QR_URL);
  const [includeLogo, setIncludeLogo] = useState(true);
  const [copied, setCopied] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    async function renderQr() {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const cleanUrl = targetUrl.trim() || DEFAULT_QR_URL;
      setQrError(null);
      setReady(false);

      try {
        await QRCode.toCanvas(canvas, cleanUrl, {
          errorCorrectionLevel: "H",
          width: 640,
          margin: 2,
          color: {
            dark: "#003528",
            light: "#FFFFFF",
          },
        });
        if (cancelled) return;

        if (includeLogo) {
          await new Promise<void>((resolve) => {
            const img = new Image();
            img.onload = () => {
              if (cancelled) {
                resolve();
                return;
              }
              const ctx = canvas.getContext("2d");
              if (ctx) {
                const size = canvas.width;
                const badgeSize = Math.round(size * 0.22);
                const padding = Math.round(badgeSize * 0.12);
                const x = Math.round((size - badgeSize) / 2);
                const y = Math.round((size - badgeSize) / 2);
                const radius = Math.round(badgeSize * 0.22);

                ctx.save();
                ctx.fillStyle = "#FFFFFF";
                ctx.beginPath();
                ctx.roundRect(x, y, badgeSize, badgeSize, radius);
                ctx.fill();

                ctx.strokeStyle = "#d1fae5";
                ctx.lineWidth = Math.max(2, Math.round(size * 0.006));
                ctx.stroke();

                ctx.drawImage(
                  img,
                  x + padding,
                  y + padding,
                  badgeSize - padding * 2,
                  badgeSize - padding * 2,
                );
                ctx.restore();
              }
              resolve();
            };
            img.onerror = () => resolve();
            img.src = "/new-logo.png?v=2";
          });
        }

        if (!cancelled) {
          setReady(true);
        }
      } catch (err) {
        if (!cancelled) {
          console.error("[admin-qr] render failed:", err);
          setQrError(
            lang === "fr"
              ? "Impossible de générer le Code QR pour ce lien."
              : "Could not generate QR code for this URL.",
          );
        }
      }
    }

    void renderQr();
    return () => {
      cancelled = true;
    };
  }, [open, targetUrl, includeLogo, lang]);

  function handleDownloadPng() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const filename = "diva-asso-qr-code.png";

    if (canvas.toBlob) {
      canvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }, "image/png");
      return;
    }

    const dataUrl = canvas.toDataURL("image/png");
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  async function handleCopyUrl() {
    const cleanUrl = targetUrl.trim() || DEFAULT_QR_URL;
    try {
      await navigator.clipboard.writeText(cleanUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    } catch {
      // Ignore clipboard failures on restricted contexts
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full flex items-center justify-center gap-2 py-3.5 px-4 rounded-xl bg-surface-container-low border border-surface-variant text-primary font-title-sm text-title-sm hover:bg-surface-container active:scale-[0.99] transition-all cursor-pointer shadow-sm"
      >
        <span className="material-symbols-outlined">qr_code_2</span>
        <span>
          {lang === "fr"
            ? "Afficher / Télécharger mon Code QR"
            : "Show / Download My QR Code"}
        </span>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-label={lang === "fr" ? "Code QR DIVA Asso" : "DIVA Asso QR Code"}
          onClick={() => setOpen(false)}
        >
          <div
            className="w-full max-w-md bg-white rounded-2xl border border-surface-variant shadow-2xl p-5 flex flex-col gap-4 max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-primary">qr_code_2</span>
                <h2 className="font-title-md text-title-md text-on-surface font-bold">
                  {lang === "fr" ? "Code QR — DIVA Asso" : "QR Code — DIVA Asso"}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={lang === "fr" ? "Fermer" : "Close"}
                className="w-8 h-8 rounded-full flex items-center justify-center text-on-surface-variant hover:bg-surface-container cursor-pointer"
              >
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>

            <p className="text-xs text-on-surface-variant leading-relaxed">
              {lang === "fr"
                ? "Les membres ou nouveaux utilisateurs peuvent scanner ce Code QR avec l'appareil photo de leur téléphone pour ouvrir directement l'application."
                : "Members or new users can scan this QR code with their phone camera to open the application directly."}
            </p>

            <div className="flex flex-col items-center gap-3">
              {/* Explicit #ffffff background even in dark mode so camera scanners read reliably */}
              <div
                className="p-3 rounded-2xl border border-emerald-200 shadow-sm flex items-center justify-center"
                style={{ backgroundColor: "#ffffff" }}
              >
                <canvas
                  ref={canvasRef}
                  className="w-56 h-56 sm:w-64 sm:h-64 block rounded-lg"
                />
              </div>

              {qrError && (
                <p className="text-xs text-red-600 font-semibold text-center">{qrError}</p>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <label className="text-xs font-semibold text-on-surface-variant">
                {lang === "fr" ? "Lien cible du Code QR" : "QR Code target link"}
              </label>
              <input
                type="url"
                value={targetUrl}
                onChange={(e) => setTargetUrl(e.target.value)}
                placeholder="https://divaasso.com"
                className="w-full rounded-xl border border-surface-variant px-3 py-2 text-xs sm:text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
              <div className="flex flex-wrap gap-1.5">
                {[
                  { label: "divaasso.com", url: "https://divaasso.com" },
                  {
                    label: lang === "fr" ? "Page connexion" : "Login page",
                    url: "https://divaasso.com/login",
                  },
                ].map((preset) => (
                  <button
                    key={preset.url}
                    type="button"
                    onClick={() => setTargetUrl(preset.url)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors cursor-pointer ${
                      targetUrl.trim() === preset.url
                        ? "bg-primary text-on-primary border-primary"
                        : "bg-surface-container-low text-on-surface-variant border-surface-variant hover:bg-surface-container"
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-on-surface cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeLogo}
                onChange={(e) => setIncludeLogo(e.target.checked)}
                className="w-4 h-4 accent-[#025b34] rounded"
              />
              <span>
                {lang === "fr"
                  ? "Afficher le logo DIVA Asso au centre"
                  : "Show DIVA Asso logo in center"}
              </span>
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={handleDownloadPng}
                disabled={!ready || Boolean(qrError)}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-primary text-on-primary font-label-md text-label-md font-bold hover:opacity-90 active:scale-[0.99] transition-all cursor-pointer disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-[18px]">download</span>
                <span>
                  {lang === "fr" ? "Télécharger (PNG)" : "Download (PNG)"}
                </span>
              </button>

              <button
                type="button"
                onClick={handleCopyUrl}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-surface-container-low border border-surface-variant text-on-surface font-label-md text-label-md font-semibold hover:bg-surface-container active:scale-[0.99] transition-all cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">
                  {copied ? "check" : "content_copy"}
                </span>
                <span>
                  {copied
                    ? lang === "fr"
                      ? "Lien copié !"
                      : "Link copied!"
                    : lang === "fr"
                      ? "Copier le lien"
                      : "Copy link"}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
