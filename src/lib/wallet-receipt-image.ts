import { formatXAF } from "@/lib/format-currency";
import type { Lang } from "@/lib/i18n/translations";

export interface ReceiptImagePayload {
  id: string;
  direction: "IN" | "OUT";
  title: string;
  subtitle: string;
  formattedAmount: string;
  fee?: number;
  date: string;
  status?: string;
  beneficiaryName?: string | null;
  payerPhone?: string | null;
  phoneLabel?: string | null;
  paymentChannel?: string | null;
  txRef?: string | null;
  balanceAfter?: number | null;
  lang?: Lang;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const words = text.trim().split(/\s+/);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let current = words[0];

  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
    }
  }
  lines.push(current);

  // Break very long single tokens (e.g. transaction refs) if still wider than maxWidth
  const finalLines: string[] = [];
  for (const line of lines) {
    if (ctx.measureText(line).width <= maxWidth) {
      finalLines.push(line);
    } else {
      let chunk = "";
      for (const ch of line) {
        if (ctx.measureText(chunk + ch).width > maxWidth && chunk.length > 0) {
          finalLines.push(chunk);
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      if (chunk) finalLines.push(chunk);
    }
  }
  return finalLines;
}

function loadLogoImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    const timer = setTimeout(() => resolve(null), 2500);
    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = src;
  });
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Generates a high-resolution branded PNG receipt for any wallet inflow or outflow
 * and triggers an automatic direct image download to the user's device/gallery.
 */
export async function downloadWalletReceiptImage(
  op: ReceiptImagePayload,
): Promise<void> {
  const lang: Lang = op.lang === "en" ? "en" : "fr";
  const width = 960;
  const cardMargin = 36;
  const cardWidth = width - cardMargin * 2;
  const innerPad = 56;
  const contentWidth = cardWidth - innerPad * 2;

  // Build metadata rows dynamically
  const rows: Array<{ label: string; value: string; bold?: boolean }> = [
    {
      label: lang === "fr" ? "Motif" : "Details",
      value: op.subtitle || op.title,
    },
  ];
  if (op.beneficiaryName) {
    rows.push({
      label: lang === "fr" ? "Membre / Nom" : "Member / Name",
      value: op.beneficiaryName,
    });
  }
  if (op.paymentChannel) {
    rows.push({
      label: lang === "fr" ? "Mode" : "Method",
      value: op.paymentChannel,
    });
  }
  if (op.payerPhone) {
    rows.push({
      label: op.phoneLabel || (lang === "fr" ? "Téléphone" : "Phone"),
      value: op.payerPhone,
    });
  }
  if (op.fee && op.fee > 0) {
    rows.push({
      label: lang === "fr" ? "Frais" : "Fee",
      value: formatXAF(op.fee),
    });
  }
  if (op.balanceAfter != null) {
    rows.push({
      label: lang === "fr" ? "Nouveau solde" : "New balance",
      value: formatXAF(op.balanceAfter),
      bold: true,
    });
  }
  rows.push({
    label: lang === "fr" ? "Date & heure" : "Date & time",
    value: op.date,
  });
  rows.push({
    label: lang === "fr" ? "Référence" : "Reference",
    value: `#${op.txRef || op.id}`,
  });

  // Pre-measure wrapped values using a temporary canvas context
  const measureCanvas = document.createElement("canvas");
  const mCtx = measureCanvas.getContext("2d");
  if (!mCtx) throw new Error("Canvas 2D non supporté par ce navigateur.");

  mCtx.font = "600 24px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif";
  const measuredRows = rows.map((row) => {
    const lines = wrapText(mCtx, row.value, contentWidth - 260);
    return {
      ...row,
      lines,
      height: Math.max(54, lines.length * 32 + 24),
    };
  });

  const rowsBoxHeight =
    measuredRows.reduce((sum, r) => sum + r.height, 0) + 28;
  const headerAreaHeight = 395;
  const footerHeight = 128;
  const totalHeight = Math.max(
    1120,
    cardMargin * 2 + headerAreaHeight + rowsBoxHeight + footerHeight + 70,
  );

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = totalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D non supporté.");

  // Background
  ctx.fillStyle = "#f1f5f3";
  ctx.fillRect(0, 0, width, totalHeight);

  // Main Card with soft shadow
  ctx.save();
  ctx.shadowColor = "rgba(0, 53, 40, 0.10)";
  ctx.shadowBlur = 28;
  ctx.shadowOffsetY = 10;
  drawRoundedRect(ctx, cardMargin, cardMargin, cardWidth, totalHeight - cardMargin * 2, 32);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.restore();

  // Clip card contents
  ctx.save();
  drawRoundedRect(ctx, cardMargin, cardMargin, cardWidth, totalHeight - cardMargin * 2, 32);
  ctx.clip();

  // Gold top accent bar
  const barGrad = ctx.createLinearGradient(cardMargin, 0, cardMargin + cardWidth, 0);
  barGrad.addColorStop(0, "#efc25b");
  barGrad.addColorStop(0.5, "#fed65b");
  barGrad.addColorStop(1, "#efc25b");
  ctx.fillStyle = barGrad;
  ctx.fillRect(cardMargin, cardMargin, cardWidth, 10);

  // Centered Logo only
  const logoImg = await loadLogoImage("/new-logo.png?v=2");
  const logoY = cardMargin + 42;
  if (logoImg) {
    const logoSize = 112;
    ctx.drawImage(logoImg, (width - logoSize) / 2, logoY, logoSize, logoSize);
  } else {
    ctx.fillStyle = "#003528";
    ctx.font = "800 32px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("REÇU OFFICIEL", width / 2, logoY + 64);
  }

  // Direction Pill
  const isCredit = op.direction === "IN";
  const dirLabel = isCredit
    ? lang === "fr"
      ? "↓ ENTRÉE D'ARGENT"
      : "↓ MONEY IN"
    : lang === "fr"
      ? "↑ SORTIE D'ARGENT"
      : "↑ MONEY OUT";
  const pillW = 280;
  const pillH = 44;
  const pillX = (width - pillW) / 2;
  const pillY = logoY + 132;
  drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 22);
  ctx.fillStyle = isCredit ? "#d1fae5" : "#fee2e2";
  ctx.fill();
  ctx.fillStyle = isCredit ? "#065f46" : "#991b1b";
  ctx.font = "800 20px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(dirLabel, width / 2, pillY + pillH / 2 + 1);

  // Operation Title
  ctx.fillStyle = "#0f172a";
  ctx.font = "800 34px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(op.title, width / 2, pillY + 96);

  // Big Amount
  ctx.fillStyle = isCredit ? "#047857" : "#dc2626";
  ctx.font = "900 54px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif";
  ctx.fillText(op.formattedAmount, width / 2, pillY + 166);

  // Status badge
  ctx.fillStyle = "#065f46";
  ctx.font = "700 22px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif";
  ctx.fillText(`✓ ${op.status || (lang === "fr" ? "Validé" : "Confirmed")}`, width / 2, pillY + 210);

  // Details Box
  const boxX = cardMargin + innerPad;
  const boxY = cardMargin + headerAreaHeight + 24;
  drawRoundedRect(ctx, boxX, boxY, contentWidth, rowsBoxHeight, 22);
  ctx.fillStyle = "#f8fafc";
  ctx.fill();
  ctx.strokeStyle = "#e2e8f0";
  ctx.lineWidth = 2;
  ctx.stroke();

  let cursorY = boxY + 24;
  for (let i = 0; i < measuredRows.length; i++) {
    const row = measuredRows[i];
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = "#64748b";
    ctx.font = "700 22px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif";
    ctx.fillText(row.label, boxX + 26, cursorY + 8);

    ctx.textAlign = "right";
    ctx.fillStyle = row.bold ? "#065f46" : "#0f172a";
    ctx.font = `${row.bold ? "800" : "600"} 23px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif`;

    let lineY = cursorY + 6;
    for (const line of row.lines) {
      ctx.fillText(line, boxX + contentWidth - 26, lineY);
      lineY += 32;
    }

    cursorY += row.height;
    if (i < measuredRows.length - 1) {
      ctx.beginPath();
      ctx.moveTo(boxX + 24, cursorY - 6);
      ctx.lineTo(boxX + contentWidth - 24, cursorY - 6);
      ctx.strokeStyle = "#e2e8f0";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  // Footer
  const footerY = totalHeight - cardMargin - footerHeight;
  const footerGrad = ctx.createLinearGradient(0, footerY, 0, footerY + footerHeight);
  footerGrad.addColorStop(0, "#025b34");
  footerGrad.addColorStop(1, "#003528");
  ctx.fillStyle = footerGrad;
  ctx.fillRect(cardMargin, footerY, cardWidth, footerHeight);

  ctx.fillStyle = "#efc25b";
  ctx.fillRect(cardMargin, footerY, cardWidth, 4);

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#ffffff";
  ctx.font = "600 22px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif";
  ctx.fillText(
    lang === "fr"
      ? "Reçu électronique certifié — Opération Portefeuille"
      : "Certified Electronic Receipt — Wallet Operation",
    width / 2,
    footerY + 46,
  );

  ctx.fillStyle = "#efc25b";
  ctx.font = "700 20px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif";
  ctx.fillText("© 2026 DIVA Asso • divaasso.com • Cameroun", width / 2, footerY + 88);

  ctx.restore();

  const rawRef = (op.txRef || op.id || "recu").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24);
  const filename = `diva-recu-${rawRef || Date.now()}.png`;

  await new Promise<void>((resolve) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          triggerBlobDownload(blob, filename);
        } else {
          const dataUrl = canvas.toDataURL("image/png");
          const a = document.createElement("a");
          a.href = dataUrl;
          a.download = filename;
          document.body.appendChild(a);
          a.click();
          a.remove();
        }
        resolve();
      },
      "image/png",
      1.0,
    );
  });
}
