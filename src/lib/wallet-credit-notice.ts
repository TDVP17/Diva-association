import type { Lang } from "@/lib/i18n/translations";

/**
 * Standard reminder appended to wallet-credit notifications so members know
 * their money stays safe in the DIVA Asso Wallet and can be withdrawn anytime
 * or kept for zero-fee contributions.
 */
export function getWalletFlexibleUsageNote(lang: Lang): string {
  return lang === "en"
    ? "You can leave your money safely in your Wallet and withdraw it whenever you need it (or keep part of it to contribute with 0% operator fees)."
    : "Vous pouvez laisser votre argent en sécurité dans votre Portefeuille et le retirer à tout moment dès que vous en avez besoin (ou l'utiliser pour cotiser sans frais opérateur).";
}
