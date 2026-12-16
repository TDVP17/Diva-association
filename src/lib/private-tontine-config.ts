import { prisma } from "@/lib/prisma";
import {
  DEFAULT_PRIVATE_COUNTRIES,
  DEFAULT_PRIVATE_TONTINE_CONFIG,
  PRIVATE_TONTINE_CONFIG_ID,
  type PrivateTontineActionOption,
  type PrivateTontineCountryOption,
  type PrivateTontineCreationConfig,
} from "./private-tontine-config-shared";

export {
  DEFAULT_PRIVATE_COUNTRIES,
  DEFAULT_PRIVATE_TONTINE_CONFIG,
  PRIVATE_TONTINE_CONFIG_ID,
  type PrivateTontineActionOption,
  type PrivateTontineCountryOption,
  type PrivateTontineCreationConfig,
};

export async function getPrivateTontineConfig(): Promise<PrivateTontineCreationConfig> {
  try {
    const row = await prisma.associationRules.findUnique({
      where: { id: PRIVATE_TONTINE_CONFIG_ID },
      select: { content: true },
    });
    if (!row?.content) return DEFAULT_PRIVATE_TONTINE_CONFIG;
    const parsed = JSON.parse(row.content) as Partial<PrivateTontineCreationConfig>;
    return {
      minSlots:
        typeof parsed.minSlots === "number" && parsed.minSlots >= 2
          ? parsed.minSlots
          : DEFAULT_PRIVATE_TONTINE_CONFIG.minSlots,
      maxSlotsLimit:
        typeof parsed.maxSlotsLimit === "number" && parsed.maxSlotsLimit >= 2
          ? parsed.maxSlotsLimit
          : DEFAULT_PRIVATE_TONTINE_CONFIG.maxSlotsLimit,
      minAmount:
        typeof parsed.minAmount === "number" && parsed.minAmount >= 500
          ? parsed.minAmount
          : DEFAULT_PRIVATE_TONTINE_CONFIG.minAmount,
      maxAmount:
        typeof parsed.maxAmount === "number" && parsed.maxAmount >= 1000
          ? parsed.maxAmount
          : DEFAULT_PRIVATE_TONTINE_CONFIG.maxAmount,
      allowedCountries:
        Array.isArray(parsed.allowedCountries) && parsed.allowedCountries.length > 0
          ? parsed.allowedCountries
          : DEFAULT_PRIVATE_COUNTRIES,
      actions:
        Array.isArray(parsed.actions) && parsed.actions.length > 0
          ? parsed.actions
          : DEFAULT_PRIVATE_TONTINE_CONFIG.actions,
    };
  } catch {
    return DEFAULT_PRIVATE_TONTINE_CONFIG;
  }
}

export async function setPrivateTontineConfig(
  config: PrivateTontineCreationConfig,
  adminId: string,
): Promise<PrivateTontineCreationConfig> {
  await prisma.associationRules.upsert({
    where: { id: PRIVATE_TONTINE_CONFIG_ID },
    create: {
      id: PRIVATE_TONTINE_CONFIG_ID,
      content: JSON.stringify(config),
      updatedByAdminId: adminId,
    },
    update: {
      content: JSON.stringify(config),
      updatedByAdminId: adminId,
    },
  });
  return config;
}

