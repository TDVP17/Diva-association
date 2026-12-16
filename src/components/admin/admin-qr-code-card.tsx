"use client";

import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import type { Lang } from "@/lib/i18n/translations";

const QR_TARGET_URL = "https://divaasso.com";

export function AdminQrCodeButton({ lang }: { lang: Lang }) {
  const [open, setOpen] = useState(false);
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
      setQrError(null);
      setReady(false);

      try {
        await QRCode.toCanvas(canvas, QR_TARGET_URL, {
          errorCorrectionLevel: "M",
          width: 640,
          margin: 4,
          color: {
            dark: "#000000",
            light: "#FFFFFF",
          },
        });
        if (!cancelled) {
          setReady(true);
        }
      } catch (err) {
        if (!cancelled) {
          console.error("[admin-qr] render failed:", err);
          setQrError(
            lang === "fr"
              ? "Impossible de générer le Code QR."
              : "Could not generate QR code.",
          );
        }
      }
    }

    void renderQr();
    return () => {
      cancelled = true;
    };
  }, [open, lang]);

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
    try {
      await navigator.clipboard.writeText(QR_TARGET_URL);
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
                  {lang === "fr" ? "Code QR — divaasso.com" : "QR Code — divaasso.com"}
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
                ? "Scannez ce Code QR avec l'appareil photo du téléphone pour ouvrir directement https://divaasso.com."
                : "Scan this QR code with a phone camera to open https://divaasso.com directly."}
            </p>

            <div className="flex flex-col items-center gap-3">
              {/* Explicit #ffffff background even in dark mode so camera scanners read reliably */}
              <div
                className="p-3 rounded-2xl border border-emerald-200 shadow-sm flex items-center justify-center"
                style={{ backgroundColor: "#ffffff" }}
              >
                <canvas
                  ref={canvasRef}
                  className="w-60 h-60 sm:w-64 sm:h-64 block rounded-lg"
                />
              </div>

              <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface-container-low border border-surface-variant text-xs font-mono font-bold text-primary">
                <span className="material-symbols-outlined text-[15px]">language</span>
                <span>{QR_TARGET_URL}</span>
              </div>

              {qrError && (
                <p className="text-xs text-red-600 font-semibold text-center">{qrError}</p>
              )}
            </div>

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
