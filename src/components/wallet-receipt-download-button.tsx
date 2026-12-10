"use client";

import { useState } from "react";
import {
  downloadWalletReceiptImage,
  type ReceiptImagePayload,
} from "@/lib/wallet-receipt-image";

export function WalletReceiptDownloadButton({
  receipt,
  className = "w-8 h-8 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white flex items-center justify-center transition-all active:scale-95 shadow-xs cursor-pointer",
}: {
  receipt: ReceiptImagePayload;
  className?: string;
}) {
  const [downloading, setDownloading] = useState(false);

  async function handleDownload(e: React.MouseEvent) {
    e.stopPropagation();
    if (downloading) return;
    setDownloading(true);
    try {
      await downloadWalletReceiptImage(receipt);
    } catch (err) {
      console.error("[receipt-image] download error:", err);
    } finally {
      setDownloading(false);
    }
  }

  return (
    <button
      type="button"
      onClick={handleDownload}
      disabled={downloading}
      aria-label={
        receipt.lang === "en"
          ? "Download receipt image"
          : "Télécharger le reçu en image"
      }
      title={
        receipt.lang === "en"
          ? "Download receipt image"
          : "Télécharger le reçu en image"
      }
      className={`${className} disabled:opacity-60`}
    >
      <span className="material-symbols-outlined text-[18px]">
        {downloading ? "hourglass_top" : "download"}
      </span>
    </button>
  );
}
