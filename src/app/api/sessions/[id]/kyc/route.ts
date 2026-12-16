import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma, withTransientRetry } from "@/lib/prisma";
import { assertJoinable, sumRegisteredSlots } from "@/lib/session-joinability";
import { checkUserFinesForJoining } from "@/lib/unsettled-fines-gate";
import { isAdminRole } from "@/lib/constants";
import { saveFile } from "@/lib/storage";
import { scheduleInAppNotifications } from "@/lib/notifications/dispatch";
import { sendEmailSafe } from "@/lib/email/resend";
import { renderBrandedEmailHtml } from "@/lib/email/template";

// No route in this project overrode Vercel's default serverless function
// timeout (10s), including this one — a real risk here specifically:
// receiving a multipart body with 3 photos over a slow/unstable mobile
// connection (this app's actual target network conditions) counts toward
// that limit before this handler's own code even starts running, and 3
// storage uploads + a DB transaction (now with its own retry delays, see
// withTransientRetry) can add up fast on top of that. A function killed
// for running too long returns Vercel's own error page, not JSON — which
// is why every failure here looked like the same generic fallback message
// regardless of cause; the client never got real JSON to parse.
export const maxDuration = 60;

const ALLOWED_TYPES: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

// The client (see compress-image.ts) compresses every photo to ~400KB
// before upload, so these limits are deliberately much tighter than an
// arbitrary "ID photo" size. Three UNCOMPRESSED phone photos can total
// 30-45MB, which blows past Vercel's ~4.5MB serverless request body limit
// — previously that surfaced only as an opaque 500 with no indication of
// which file (or that size was even the problem). MAX_BYTES_PER_FILE
// leaves generous headroom over the ~400KB target; MAX_COMBINED_BYTES is
// the real guard against the platform limit.
const MAX_BYTES_PER_FILE = 1.5 * 1024 * 1024;
const MAX_COMBINED_BYTES = 4 * 1024 * 1024;

type DocumentFieldName = "documentImage" | "documentBackImage" | "selfieImage";
type DocumentType = "CNI" | "RECEPISSE" | "SELFIE";

function formatBytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

function readImageFile(formData: FormData, field: string): File | null {
  const file = formData.get(field);
  return file instanceof File && file.size > 0 ? file : null;
}

/**
 * Members submit their ID document + selfie photo directly (no third-party
 * verification service) — an admin reviews them by hand in
 * /admin/membership-requests, the same way a membership request is already
 * approved/rejected. Replaces the previous Didit-hosted flow, which billed
 * per verification; not viable for this association's budget.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Admin accounts cannot join tontine sessions" }, { status: 403 });
  }

  const { id: tontineSessionId } = await params;

  try {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch (err) {
      // Most likely cause: the request body exceeded the platform's size
      // limit (Vercel serverless functions cap request bodies at ~4.5MB).
      // The client-side compression + pre-upload size guard are meant to
      // stop this before it's ever sent, so reaching here means a bypass
      // (JS disabled, a stale cached bundle) — still worth a precise
      // message instead of falling through to the generic 500 below.
      console.error("[sessions/kyc] failed to parse multipart form data (likely oversized body):", err);
      return NextResponse.json(
        {
          error: "Upload too large — the combined photos exceeded the server's request size limit",
          errorKey: "kycCombinedTooLarge",
          errorVars: { size: "?", max: formatBytes(MAX_COMBINED_BYTES) },
        },
        { status: 413 },
      );
    }

    // CNI requires both sides; Récépissé back is optional; SELFIE is the
    // new simplified flow — only a selfie photo is required, no document.
    const documentTypeRaw = (formData.get("documentType") as string | null) ?? "CNI";
    if (documentTypeRaw !== "CNI" && documentTypeRaw !== "RECEPISSE" && documentTypeRaw !== "SELFIE") {
      return NextResponse.json(
        { error: `Invalid document type: ${documentTypeRaw}`, errorKey: "kycInvalidDocumentTypeSelection" },
        { status: 400 },
      );
    }
    const documentType: DocumentType = documentTypeRaw;
    const isSelfieOnly = documentType === "SELFIE";
    const backImageRequired = documentType === "CNI";

    const fields: { field: DocumentFieldName; file: File | null; required: boolean }[] = [
      { field: "documentImage", file: readImageFile(formData, "documentImage"), required: !isSelfieOnly },
      { field: "documentBackImage", file: readImageFile(formData, "documentBackImage"), required: !isSelfieOnly && backImageRequired },
      { field: "selfieImage", file: readImageFile(formData, "selfieImage"), required: true },
    ];

    for (const { field, file, required } of fields) {
      if (!file) {
        if (!required) continue; // Récépissé's back photo — legitimately absent
        return NextResponse.json(
          { error: `Missing required file: ${field}`, errorKey: "kycMissingDocument", errorVars: { field } },
          { status: 400 },
        );
      }
      if (!ALLOWED_TYPES[file.type]) {
        return NextResponse.json(
          {
            error: `Invalid file type for ${field}: ${file.type || "unknown"}`,
            errorKey: "kycInvalidDocumentType",
            errorVars: { field, type: file.type || "?" },
          },
          { status: 400 },
        );
      }
      if (file.size > MAX_BYTES_PER_FILE) {
        return NextResponse.json(
          {
            error: `${field} is ${formatBytes(file.size)}, over the ${formatBytes(MAX_BYTES_PER_FILE)} limit`,
            errorKey: "kycDocumentTooLarge",
            errorVars: { field, size: formatBytes(file.size), max: formatBytes(MAX_BYTES_PER_FILE) },
          },
          { status: 400 },
        );
      }
    }

    const referrerName = (formData.get("referrerName") as string | null)?.trim() ?? "";
    const referrerUserIdRaw = (formData.get("referrerUserId") as string | null)?.trim() ?? "";
    if (!referrerName) {
      return NextResponse.json(
        { error: "Missing referrer name", errorKey: "kycMissingReferrerName" },
        { status: 400 },
      );
    }

    // Resolve and validate the designated Guarantor (must be an APPROVED member of a cotisation)
    let verifiedGuarantor: { id: string; name: string; email: string | null; preferredLang: string | null } | null = null;
    if (referrerUserIdRaw) {
      verifiedGuarantor = await prisma.user.findFirst({
        where: {
          id: referrerUserIdRaw,
          isBanned: false,
          NOT: { id: session.user.id },
          memberships: { some: { status: "APPROVED" } },
        },
        select: { id: true, name: true, email: true, preferredLang: true },
      });
      if (!verifiedGuarantor) {
        return NextResponse.json(
          { error: "Le garant sélectionné doit être un membre actif inscrit dans une cotisation DIVA Asso." },
          { status: 400 },
        );
      }
    }
    const referrerPhoneRaw = (formData.get("referrerPhone") as string | null)?.trim() ?? "";
    const referrerPhoneDigits = referrerPhoneRaw.replace(/\D/g, "");
    if (referrerPhoneDigits && (referrerPhoneDigits.length < 8 || referrerPhoneDigits.length > 15)) {
      return NextResponse.json(
        { error: "Invalid referrer phone number", errorKey: "kycInvalidReferrerPhone" },
        { status: 400 },
      );
    }
    // Phone is optional for the simplified SELFIE flow but validated if provided
    const applicantFullName = (formData.get("applicantFullName") as string | null)?.trim() ?? "";
    const residenceCity = (formData.get("residenceCity") as string | null)?.trim() ?? "";
    const residenceNeighborhood = (formData.get("residenceNeighborhood") as string | null)?.trim() ?? "";
    const latitudeRaw = (formData.get("latitude") as string | null)?.trim() ?? "";
    const longitudeRaw = (formData.get("longitude") as string | null)?.trim() ?? "";

    const uploadedImagesCount = fields.filter((f) => f.file !== null).length;
    if (uploadedImagesCount < 2) {
      return NextResponse.json(
        {
          error: "Veuillez fournir au minimum 2 photos : votre photo et votre CNI / récépissé.",
          errorKey: "kycAtLeastTwoImagesRequired",
        },
        { status: 400 },
      );
    }

    const lat = parseFloat(latitudeRaw);
    const lon = parseFloat(longitudeRaw);
    if (isNaN(lat) || isNaN(lon)) {
      return NextResponse.json(
        {
          error: "Le partage de votre position géographique est obligatoire.",
          errorKey: "kycLocationRequired",
        },
        { status: 400 },
      );
    }

    const combinedSize = (fields[0].file?.size ?? 0) + (fields[1].file?.size ?? 0) + (fields[2].file?.size ?? 0);
    if (combinedSize > MAX_COMBINED_BYTES) {
      return NextResponse.json(
        {
          error: `Combined upload size ${formatBytes(combinedSize)} exceeds ${formatBytes(MAX_COMBINED_BYTES)}`,
          errorKey: "kycCombinedTooLarge",
          errorVars: { size: formatBytes(combinedSize), max: formatBytes(MAX_COMBINED_BYTES) },
        },
        { status: 400 },
      );
    }

    // Each remaining DB-touching section gets its own try/catch with a
    // distinct errorKey — deliberately more granular than one outer catch,
    // so a real failure is identifiable straight from the (translated) text
    // shown on screen, without needing server log access to tell which
    // step broke.
    let tontineSession;
    try {
      tontineSession = await prisma.tontineSession.findUnique({
        where: { id: tontineSessionId },
        include: { memberships: { select: { status: true, slotCount: true } } },
      });
    } catch (err) {
      console.error("[sessions/kyc] session lookup failed:", err);
      return NextResponse.json(
        { error: "Could not load this cotisation's details", errorKey: "kycSessionLookupFailed" },
        { status: 502 },
      );
    }
    if (!tontineSession) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const joinable = assertJoinable(
      { ...tontineSession, maxSlots: tontineSession.maxSlots ? Number(tontineSession.maxSlots) : null },
      sumRegisteredSlots(tontineSession.memberships),
    );
    if (!joinable.ok) {
      return NextResponse.json({ error: joinable.error }, { status: joinable.status });
    }

    const finesCheck = await checkUserFinesForJoining(session.user.id, tontineSessionId);
    if (!finesCheck.canJoin) {
      return NextResponse.json(
        {
          error: finesCheck.error,
          errorKey: "unsettledFinesBlockJoin",
          totalUnpaid: finesCheck.totalUnpaidAmount,
        },
        { status: 403 },
      );
    }

    let existingMembership;
    try {
      existingMembership = await prisma.membership.findUnique({
        where: { userId_tontineSessionId: { userId: session.user.id, tontineSessionId } },
      });
    } catch (err) {
      console.error("[sessions/kyc] existing-membership check failed:", err);
      return NextResponse.json(
        { error: "Could not check your membership status", errorKey: "kycMembershipCheckFailed" },
        { status: 502 },
      );
    }
    if (existingMembership) {
      if (existingMembership.status === "BANNED") {
        return NextResponse.json(
          { error: "Vous avez été banni de cette cotisation.", errorKey: "membershipBanned" },
          { status: 403 },
        );
      }
      if (existingMembership.status !== "REJECTED") {
        return NextResponse.json({ status: existingMembership.status });
      }
    }

    const stamp = Date.now();
    const documentFrontFile = fields[0].file; // may be null for SELFIE flow
    const documentBackFile = fields[1].file; // may be null for a Récépissé or SELFIE flow
    const selfieFile = fields[2].file!;

    const documentFrontKey = documentFrontFile
      ? `kyc-documents/${session.user.id}/${stamp}-document-front${ALLOWED_TYPES[documentFrontFile.type]}`
      : null;
    const documentBackKey = documentBackFile
      ? `kyc-documents/${session.user.id}/${stamp}-document-back${ALLOWED_TYPES[documentBackFile.type]}`
      : null;
    const selfieKey = `kyc-documents/${session.user.id}/${stamp}-selfie${ALLOWED_TYPES[selfieFile.type]}`;

    // Uploaded concurrently — three round trips to Supabase Storage summed
    // sequentially was real latency on a slow mobile connection, stacking on
    // top of the request body's own (also slow, also counted against
    // maxDuration) upload time. Promise.allSettled still lets a failure be
    // attributed to the specific document that failed, instead of either
    // losing that precision (Promise.all) or paying the sequential latency
    // cost just to keep it.
    const uploads: { field: DocumentFieldName; key: string; file: File }[] = [
      ...(documentFrontFile && documentFrontKey
        ? [{ field: "documentImage" as const, key: documentFrontKey, file: documentFrontFile }]
        : []),
      ...(documentBackFile && documentBackKey
        ? [{ field: "documentBackImage" as const, key: documentBackKey, file: documentBackFile }]
        : []),
      { field: "selfieImage" as const, key: selfieKey, file: selfieFile },
    ];
    const uploadResults = await Promise.allSettled(
      uploads.map(({ key, file }) => file.arrayBuffer().then((buf) => saveFile(key, Buffer.from(buf)))),
    );
    const failedUpload = uploadResults.findIndex((r) => r.status === "rejected");
    if (failedUpload !== -1) {
      const { field, key } = uploads[failedUpload];
      console.error(
        `[sessions/kyc] storage upload failed for ${field} (key=${key}):`,
        (uploadResults[failedUpload] as PromiseRejectedResult).reason,
      );
      return NextResponse.json(
        { error: `Could not upload ${field} to storage`, errorKey: "kycUploadFailed", errorVars: { field } },
        { status: 502 },
      );
    }

    // The uploads above take real time on a slow connection, which widens
    // the gap since the existence check at the top of this handler — two
    // submits (double-tap, or a client retry after a slow/timed-out
    // response) can both pass that check before either has written
    // anything, each creating its own Membership/KycVerification/
    // notification. A Postgres advisory lock keyed on (userId,
    // tontineSessionId) serializes concurrent requests for the same pair
    // even though no Membership row may exist yet to row-lock directly —
    // the second request then sees the first one's already-PENDING row and
    // exits without duplicating anything.
    let result;
    try {
      result = await withTransientRetry(
        () =>
          prisma.$transaction(async (tx) => {
            // $executeRaw, not $queryRaw — pg_advisory_xact_lock() returns
            // void, and Prisma 7's client-engine-runtime (used with the
            // @prisma/adapter-pg driver adapter this project relies on)
            // can't deserialize a void-typed result column: every call
            // through $queryRaw threw P2010 "UnsupportedNativeDataType",
            // unconditionally failing this transaction on every single
            // attempt. $executeRaw only needs a row count, never attempts
            // to deserialize column values, and works correctly.
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${session.user.id}:${tontineSessionId}`}))`;

            const fresh = await tx.membership.findUnique({
              where: { userId_tontineSessionId: { userId: session.user.id, tontineSessionId } },
            });
            if (fresh) {
              if (fresh.status === "BANNED") {
                return { alreadyPending: true as const, status: "BANNED" };
              }
              if (fresh.status !== "REJECTED") {
                return { alreadyPending: true as const, status: fresh.status };
              }
            }

            const membership = await tx.membership.upsert({
              where: { userId_tontineSessionId: { userId: session.user.id, tontineSessionId } },
              create: { userId: session.user.id, tontineSessionId, status: "PENDING" },
              update: { status: "PENDING", rejectionReason: null },
            });

            await tx.kycVerification.create({
              data: {
                userId: session.user.id,
                tontineSessionId,
                membershipId: membership.id,
                documentType: isSelfieOnly ? "CNI" : documentType, // Store as CNI in DB for backward compat
                status: "PENDING",
                documentImageUrl: documentFrontKey ? `/api/files/${documentFrontKey}` : null,
                documentBackImageUrl: documentBackKey ? `/api/files/${documentBackKey}` : null,
                selfieImageUrl: `/api/files/${selfieKey}`,
                referrerName: verifiedGuarantor ? verifiedGuarantor.name : referrerName,
                referrerPhone: referrerPhoneDigits || null,
                referrerUserId: verifiedGuarantor ? verifiedGuarantor.id : null,
                guarantorStatus: verifiedGuarantor ? "PENDING" : "NONE",
              },
            });

            const locationUpdate: {
              city?: string;
              neighborhood?: string;
              name?: string;
              latitude?: number;
              longitude?: number;
            } = {};
            if (residenceCity) locationUpdate.city = residenceCity;
            if (residenceNeighborhood) locationUpdate.neighborhood = residenceNeighborhood;
            if (applicantFullName) locationUpdate.name = applicantFullName;
            if (!isNaN(lat) && !isNaN(lon)) {
              locationUpdate.latitude = lat;
              locationUpdate.longitude = lon;
            }

            if (Object.keys(locationUpdate).length > 0 && typeof tx.user?.update === "function") {
              await tx.user.update({
                where: { id: session.user.id },
                data: locationUpdate,
              }).catch((err: unknown) => console.error("[sessions/kyc] failed to update user profile:", err));
            }

            return { alreadyPending: false as const };
          }),
        "sessions/kyc membership+kycVerification transaction",
      );
    } catch (err) {
      console.error("[sessions/kyc] membership+kycVerification transaction failed:", err);
      return NextResponse.json(
        { error: "Could not save your submission", errorKey: "kycTransactionFailed" },
        { status: 502 },
      );
    }

    if (result.alreadyPending) {
      return NextResponse.json({ status: result.status });
    }

    // The member's actual submission (membership + KYC row, including their
    // uploaded documents) is already durably saved at this point — nothing
    // past here should be able to turn that success into an error response.
    // Notifying admins is a best-effort side effect; failing quietly and
    // logging is strictly better than telling the member their submission
    // failed when it didn't.
    try {
      const admins = await prisma.user.findMany({
        where: { role: { in: ["ADMIN", "PRESIDENT"] } },
        select: { id: true },
      });
      await scheduleInAppNotifications({
        tontineSessionId,
        type: "NEW_MEMBERSHIP_REQUEST",
        recipients: admins.map((a) => ({
          userId: a.id,
          message: `${session.user.name ?? "A member"} requested to join a cotisation.`,
          messageKey: "newMembershipRequestMessage",
          messageVars: { name: session.user.name ?? "A member" },
          actionUrl: "/admin/membership-requests",
        })),
      });

      // Notify the chosen Guarantor with full solidarity & liability breakdown
      if (verifiedGuarantor) {
        const applicantLabel = applicantFullName || session.user.name || "Un nouveau membre";
        const gLang = verifiedGuarantor.preferredLang === "en" ? "en" : "fr";
        const sTitle = tontineSession.title || tontineSession.type;
        await scheduleInAppNotifications({
          tontineSessionId,
          type: "ADMIN_BROADCAST",
          recipients: [
            {
              userId: verifiedGuarantor.id,
              message:
                gLang === "fr"
                  ? `🤝 Demande de garant : ${applicantLabel} souhaite intégrer « ${sTitle} » et vous désigne comme garant. En acceptant, vous acceptez de porter son fardeau financier (disparition, fuite, injoignabilité, abandon ou impayés après bouffe) avec prélèvement possible sur votre Portefeuille et vos cagnottes DIVA Asso. Cliquez ici pour lire tous les détails et répondre.`
                  : `🤝 Guarantor request: ${applicantLabel} wishes to join "${sTitle}" and designates you as guarantor. By accepting, you bear joint financial liability in case of disappearance, flight, unreachable phone, abandonment, or default after payout (with deduction possible from your Wallet/payouts). Tap to review full details.`,
              actionUrl: "/guarantor-requests",
            },
          ],
        }).catch(() => {});

        if (verifiedGuarantor.email) {
          const emailHtml = renderBrandedEmailHtml({
            title: gLang === "fr" ? "Demande de garant — Action requise 🤝" : "Guarantor Request — Action Required 🤝",
            bodyText:
              gLang === "fr"
                ? `Salut ${verifiedGuarantor.name},\n\n${applicantLabel} souhaite intégrer la cotisation « ${sTitle} » et vous a désigné comme son garant officiel.\n\n⚠️ IMPORTANT — DÉTAIL DE VOS ENGAGEMENTS DE GARANT :\nEn acceptant d'être son garant, vous acceptez expressément de porter son fardeau financier et d'être solidairement responsable dans tous les cas suivants :\n• En cas de disparition, de fuite, de changement de numéro ou d'injoignabilité après avoir déjà perçu sa cagnotte (« bouffé ») ;\n• En cas de retard prolongé, d'impayés de ses cotisations, de ses amendes de retard ou de tout prêt lié à la tontine ;\n• En cas d'abandon en plein cycle ou d'insolvabilité avérée : vous vous engagez à rembourser intégralement sa dette à sa place ;\n• Autorisation de recouvrement : DIVA Asso pourra retenir et prélever directement les sommes dues sur votre Portefeuille DIVA Asso et sur vos propres cagnottes (« bouffes »).\n\nL'administrateur ne pourra valider l'entrée de ${applicantLabel} qu'après votre acceptation explicite. Vous êtes libre d'accepter ou de refuser.`
                : `Hello ${verifiedGuarantor.name},\n\n${applicantLabel} requested to join "${sTitle}" and designated you as their official guarantor.\n\n⚠️ IMPORTANT — FULL GUARANTOR LIABILITY DETAILS:\nBy accepting, you expressly agree to bear their financial burden and remain jointly liable in all the following cases:\n• Disappearance, flight, phone change, or becoming unreachable after already receiving a payout;\n• Repeated late payments or default on contributions, fines, or loans;\n• Abandoning the cycle mid-way or insolvency: you agree to cover their unpaid balance;\n• Direct recovery: DIVA Asso may deduct any unpaid sums directly from your DIVA Asso Wallet and your own payouts.\n\nThe admin can only approve their entry after your explicit acceptance.`,
            actionUrl: "/guarantor-requests",
            actionLabel: gLang === "fr" ? "Lire les engagements & Répondre" : "Review Commitments & Respond",
            recipientName: verifiedGuarantor.name,
            lang: gLang,
          });
          await sendEmailSafe(
            verifiedGuarantor.email,
            gLang === "fr"
              ? `DIVA Asso — ${applicantLabel} vous demande d'être son garant`
              : `DIVA Asso — ${applicantLabel} asked you to be their guarantor`,
            emailHtml,
          ).catch(() => {});
        }
      }
    } catch (err) {
      console.error("[sessions/kyc] admin notification scheduling failed (submission was still saved):", err);
    }

    return NextResponse.json({ ok: true, status: "PENDING" });
  } catch (err) {
    console.error("[sessions/kyc] unexpected error:", err);
    return NextResponse.json(
      { error: "Could not submit your documents. Please try again." },
      { status: 500 },
    );
  }
}
