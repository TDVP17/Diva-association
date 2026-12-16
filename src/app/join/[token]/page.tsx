import Link from "next/link";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { getLang } from "@/lib/i18n/get-lang";
import { getTontineTypeLabel } from "@/lib/tontine-labels";
import { checkUserFinesForJoining } from "@/lib/unsettled-fines-gate";
import { JoinPrivateClient } from "./join-private-client";

export default async function JoinPrivateTontinePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const [{ token }, lang] = await Promise.all([params, getLang()]);

  const tontine = await prisma.tontineSession.findUnique({
    where: { inviteToken: token },
    include: {
      creator: { select: { name: true } },
      memberships: { select: { userId: true, status: true } },
    },
  });

  if (!tontine || !tontine.isPrivate || tontine.privateApprovalStatus !== "APPROVED") {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white rounded-3xl p-8 text-center shadow-lg border border-slate-200 flex flex-col items-center gap-3">
          <div className="w-14 h-14 rounded-full bg-red-50 text-red-600 flex items-center justify-center">
            <span className="material-symbols-outlined text-3xl">link_off</span>
          </div>
          <h1 className="text-xl font-bold text-slate-900">
            {lang === "fr" ? "Lien d'invitation introuvable" : "Invitation link not found"}
          </h1>
          <p className="text-sm text-slate-500">
            {lang === "fr"
              ? "Ce lien d'invitation est invalide, expiré ou a été réinitialisé par le gestionnaire de la tontine privée."
              : "This invitation link is invalid, expired, or has been reset by the private tontine manager."}
          </p>
          <Link
            href="/dashboard"
            className="mt-2 px-5 py-2.5 rounded-xl bg-emerald-800 text-white font-bold text-sm hover:opacity-90 transition-opacity"
          >
            {lang === "fr" ? "Retour à l'accueil DIVA Asso" : "Back to DIVA Asso Home"}
          </Link>
        </div>
      </div>
    );
  }

  const session = await auth();
  const existing = session?.user?.id
    ? tontine.memberships.find((m) => m.userId === session.user.id)
    : null;

  const approvedMembersCount = tontine.memberships.filter((m) => m.status === "APPROVED").length;
  const finesCheck = session?.user?.id
    ? await checkUserFinesForJoining(session.user.id, tontine.id)
    : { canJoin: true, error: undefined };

  return (
    <JoinPrivateClient
      token={token}
      lang={lang}
      isSignedIn={Boolean(session?.user?.id)}
      finesBlocked={!finesCheck.canJoin}
      finesBlockedError={finesCheck.error ?? null}
      tontine={{
        id: tontine.id,
        title: tontine.title || (lang === "fr" ? "Cotisation Privée" : "Private Cotisation"),
        description: tontine.description,
        typeLabel: getTontineTypeLabel(tontine.type, lang),
        amount: Number(tontine.amount),
        fee: Number(tontine.fee),
        startDate: tontine.startDate.toISOString(),
        limitTime: tontine.limitTime,
        maxSlots: tontine.maxSlots ? Number(tontine.maxSlots) : null,
        creatorName: tontine.creator?.name ?? "DIVA Asso",
        approvedMembersCount,
        isClosed: tontine.status === "CLOSED",
        isPaused: tontine.isPaused,
        isLocked: tontine.lockedAt !== null,
        myMembershipStatus: existing?.status ?? null,
      }}
    />
  );
}

