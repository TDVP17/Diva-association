import type { PaymentProvider } from "@/generated/prisma/enums";

/**
 * Payment-processing fee charged on top of the contribution base amount:
 * - Public cotisations: 3.1%
 * - Private cotisations: 5.1%
 * Wallet payments remain strictly 0%.
 */
export const PROVIDER_FEE_CONFIG: Record<PaymentProvider, { totalRate: number; presidentRate: number }> = {
  FAPSHI: { totalRate: 0.031, presidentRate: 0.003 },
};

export const PRIVATE_PROVIDER_FEE_RATE = 0.051;
export const PRIVATE_PRESIDENT_FEE_RATE = 0.023;

export interface ProviderFeeBreakdown {
  baseAmount: number;
  feeRatePercent: number;
  providerFeeAmount: number;
  providerShareAmount: number;
  presidentFeeShareAmount: number;
  totalCharged: number;
}

export function computeProviderFee(
  provider: PaymentProvider,
  baseAmount: number,
  options?: { isPrivate?: boolean },
): ProviderFeeBreakdown {
  const isPrivate = Boolean(options?.isPrivate);
  const config = PROVIDER_FEE_CONFIG[provider];
  const totalRate = isPrivate ? PRIVATE_PROVIDER_FEE_RATE : config.totalRate;
  const presidentRate = isPrivate ? PRIVATE_PRESIDENT_FEE_RATE : config.presidentRate;

  const providerFeeAmount = Math.round(baseAmount * totalRate);
  const presidentFeeShareAmount = Math.round(baseAmount * presidentRate);
  const providerShareAmount = providerFeeAmount - presidentFeeShareAmount;

  return {
    baseAmount,
    feeRatePercent: isPrivate ? 5.1 : 3.1,
    providerFeeAmount,
    providerShareAmount,
    presidentFeeShareAmount,
    totalCharged: baseAmount + providerFeeAmount,
  };
}
