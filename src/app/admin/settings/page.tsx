import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { getLang, getTranslator } from "@/lib/i18n/get-lang";
import { AvatarUpload } from "@/app/(app)/profile/avatar-upload";
import { InlineField } from "@/app/(app)/profile/inline-field";
import { InlinePasswordField } from "@/app/(app)/profile/inline-password-field";
import { updatePhoneAction, updateEmailAction } from "@/app/(app)/profile/actions";
import { getAssociationRules } from "@/lib/association-rules";
import { getPrivateTontineRules } from "@/lib/private-tontine-rules";
import { getPrivateTontineConfig } from "@/lib/private-tontine-config";
import { getGlobalWithdrawalLimits } from "@/lib/withdrawal-limits";
import { getFallbackPaymentConfig } from "@/lib/fallback-payment-config";
import { FallbackPaymentEditor } from "@/components/admin/fallback-payment-editor";
import { GeneralRulesEditor } from "./general-rules-editor";
import { PrivateRulesEditor } from "./private-rules-editor";
import { PrivateConfigEditor } from "./private-config-editor";
import { WithdrawalLimitsEditor } from "./withdrawal-limits-editor";
import { SignOutButton } from "@/components/sign-out-button";
import { signOutToLoginAction } from "@/lib/auth-actions";
import { ROLE_KEY } from "@/lib/role-label";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function AdminSettingsPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  const lang = await getLang();
  const t = getTranslator(lang);

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { name: true, email: true, avatar: true, image: true, phone: true, role: true },
  });
  if (!user) redirect("/login");

  const [generalRules, privateRules, privateConfig, withdrawalLimits, fallbackConfig] = await Promise.all([
    getAssociationRules(),
    getPrivateTontineRules(),
    getPrivateTontineConfig(),
    getGlobalWithdrawalLimits(),
    getFallbackPaymentConfig(),
  ]);

  return (
    <main className="px-container-padding pt-stack-gap-lg pb-32 max-w-md mx-auto w-full">
      <div className="flex flex-col items-center mb-stack-gap-lg">
        <AvatarUpload currentAvatarUrl={user.avatar ?? user.image} userName={user.name} lang={lang} />
        <h1 className="font-title-md text-title-md text-primary mt-3">{user.name}</h1>
      </div>

      <div className="bg-white rounded-xl shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-surface-variant overflow-hidden mb-stack-gap-lg">
        <InlineField
          label={t("emailLabel")}
          currentValue={user.email}
          fieldName="email"
          purpose="EMAIL_CHANGE"
          action={updateEmailAction}
          lang={lang}
          inputType="email"
        />
        <InlineField
          label={t("phoneLabel")}
          currentValue={user.phone ?? ""}
          fieldName="phone"
          purpose="PHONE_CHANGE"
          action={updatePhoneAction}
          lang={lang}
          inputType="tel"
        />
        <div className="flex justify-between items-center px-4 py-3 border-t border-surface-variant">
          <span className="font-label-sm text-label-sm text-on-surface-variant">{t("roleLabel")}</span>
          <span className="font-label-md text-label-md text-on-surface">{t(ROLE_KEY[user.role] ?? "roleMember")}</span>
        </div>
      </div>

      <section className="mb-stack-gap-lg">
        <InlinePasswordField lang={lang} />
      </section>

      <section className="mb-stack-gap-lg bg-red-50 border-2 border-red-300 rounded-xl p-4 shadow-sm">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="material-symbols-outlined text-red-600 text-[26px]">lock</span>
            <div>
              <h2 className="font-title-md text-sm font-bold text-red-950">
                {lang === "fr" ? "Sécurité & Bouton Panique" : "Security & Panic Button"}
              </h2>
              <p className="text-xs text-red-800">
                {lang === "fr"
                  ? "Verrouillage total de l'application & audit des attaques"
                  : "Total app lockdown & security attack audit"}
              </p>
            </div>
          </div>
          <Link
            href="/admin/security"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-red-600 hover:bg-red-700 active:scale-95 text-white text-xs font-bold transition-all shadow-xs flex-shrink-0"
          >
            <span>{lang === "fr" ? "Gérer" : "Manage"}</span>
            <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
          </Link>
        </div>
      </section>

      <section className="mb-stack-gap-lg bg-white rounded-xl shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-surface-variant p-4">
        <h2 className="font-title-md text-title-md text-primary flex items-center gap-2 mb-2">
          <span className="material-symbols-outlined">phonelink_setup</span>
          {t("fallbackConfigTitle")}
        </h2>
        <FallbackPaymentEditor initialConfig={fallbackConfig} lang={lang} />
      </section>

      <section className="mb-stack-gap-lg bg-white rounded-xl shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-surface-variant p-4">
        <h2 className="font-title-md text-title-md text-on-surface mb-stack-gap-md">{t("editGeneralRules")}</h2>
        <GeneralRulesEditor initialContent={generalRules} lang={lang} />
      </section>

      <section className="mb-stack-gap-lg bg-white rounded-xl shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-surface-variant p-4">
        <h2 className="font-title-md text-title-md text-primary flex items-center gap-2 mb-2">
          <span className="material-symbols-outlined">payments</span>
          {lang === "fr" ? "Plafonds de retrait (Min / Max)" : "Withdrawal Limits (Min / Max)"}
        </h2>
        <WithdrawalLimitsEditor initialLimits={withdrawalLimits} lang={lang} />
      </section>

      <section className="mb-stack-gap-lg bg-white rounded-xl shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-surface-variant p-4">
        <h2 className="font-title-md text-title-md text-primary flex items-center gap-2 mb-2">
          <span className="material-symbols-outlined">lock</span>
          {lang === "fr" ? "Règles des cotisations privées" : "Private Cotisation Rules"}
        </h2>
        <PrivateRulesEditor initialContent={privateRules.content} lang={lang} />
      </section>

      <section className="mb-stack-gap-lg bg-white rounded-xl shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-surface-variant p-4">
        <h2 className="font-title-md text-title-md text-primary flex items-center gap-2 mb-2">
          <span className="material-symbols-outlined">tune</span>
          {lang === "fr" ? "Options de création (Cotisations privées)" : "Private Cotisation Creation Options"}
        </h2>
        <PrivateConfigEditor initialConfig={privateConfig} lang={lang} />
      </section>

      <section className="mb-stack-gap-lg">
        <SignOutButton lang={lang} onLogout={signOutToLoginAction} variant="outline" />
      </section>
    </main>
  );
}
