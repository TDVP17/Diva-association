import { type SupabaseClient } from "@supabase/supabase-js";
import {
  ALL_TONTINE_TYPES,
  computeFine,
  createId,
  formatXAF,
  getCameroonDateParts,
  getCutoffInstant,
  getCycleDateForRound,
  getNextDueDate,
  isContributionDay,
  isPayoutInfoUnlockTime,
  isSessionCycleFinished,
  renderAdvanceReminderMessage,
  renderCycleEndRemovedUnpaidFinesMessage,
  renderCycleEndStayOrLeaveMessage,
  renderFineNoticeMessage,
  renderFoodTurnMessage,
  renderLastDayUnpaidFinesMessage,
  renderOverdueBlockingMessage,
  renderReminderEveMessage,
  renderReminderNoonMessage,
  renderReminderUrgentMessage,
  renderTurnReminderTomorrowMessage,
  renderWeeklyTurnPendingMessage,
  toDueDateKey,
  type TontineType,
} from "./engine.ts";

interface TaskResult {
  task: string;
  ok: boolean;
  checkedAt: string;
  details: Record<string, unknown>;
  error?: string;
}

// ---------------------------------------------------------------------------
// 0. TÂCHE : Cotisation automatique J-1 depuis le Portefeuille (08h00 WAT)
// Uniquement pour ceux qui n'ont pas encore cotisé ET ont un solde > 0 :
// - Solde >= total dû -> débite automatiquement tous les noms & notifie
// - 0 < solde < total dû -> ne prélève rien & notifie du solde insuffisant
// - Solde === 0 -> aucune action, aucune notification
// ---------------------------------------------------------------------------
export async function runAutoWalletJMinus1Task(
  supabase: SupabaseClient,
  now = new Date(),
): Promise<{
  checkedSessions: number;
  eligibleSessionsJMinus1: number;
  paidSlotsCount: number;
  warnedInsufficientCount: number;
  errors: string[];
}> {
  const parts = getCameroonDateParts(now);
  if (parts.hours < 8) {
    return {
      checkedSessions: 0,
      eligibleSessionsJMinus1: 0,
      paidSlotsCount: 0,
      warnedInsufficientCount: 0,
      errors: [],
    };
  }
  const cmrDayStartIso = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day) - 3600 * 1000,
  ).toISOString();

  const { data: activeSessions, error: sessQueryErr } = await supabase
    .from("tontine_sessions")
    .select("id, title, type, amount, fee, isPrivate, privateApprovalStatus, privateConfig")
    .eq("status", "ACTIVE")
    .eq("isPaused", false)
    .is("softDeletedAt", null);

  let eligibleSessionsJMinus1 = 0;
  let paidSlotsCount = 0;
  let warnedInsufficientCount = 0;
  const errors: string[] = [];
  if (sessQueryErr) {
    errors.push(`sessions_query:${sessQueryErr.message}`);
  }

  for (const sess of (activeSessions || []) as any[]) {
    if (sess.isPrivate && sess.privateApprovalStatus !== "APPROVED") continue;
    const privCfg = sess.privateConfig as { selectedActions?: string[] } | null;
    if (
      sess.isPrivate &&
      Array.isArray(privCfg?.selectedActions) &&
      !privCfg.selectedActions.includes("allow_wallet_auto")
    ) {
      continue;
    }

    const nextDue = getNextDueDate(sess.type as TontineType, now);
    const diffDays = Math.round(
      (toDueDateKey(nextDue).getTime() - toDueDateKey(now).getTime()) / (24 * 60 * 60 * 1000),
    );
    if (diffDays !== 1) continue;
    eligibleSessionsJMinus1++;

    const dueDateIso = toDueDateKey(nextDue).toISOString();
    const amount = Number(sess.amount || 0);
    const fee = Number(sess.fee || 0);
    const totalPerSlot = amount + fee;
    if (totalPerSlot <= 0) continue;

    const { data: approvedMembers } = await supabase
      .from("memberships")
      .select(`
        id,
        userId,
        user:users!inner(id, name, email, walletBalance, preferredLang, isBanned),
        slots:membership_slots(id, beneficiaryName, officialPosition)
      `)
      .eq("tontineSessionId", sess.id)
      .eq("status", "APPROVED");

    const allSlots = (approvedMembers || []).flatMap((m: any) => m.slots || []);
    if (allSlots.length === 0) continue;

    const { data: alreadyPaidRows } = await supabase
      .from("contributions")
      .select("membershipSlotId")
      .in("membershipSlotId", allSlots.map((s: any) => s.id))
      .eq("dueDate", dueDateIso)
      .eq("status", "PAID");
    const paidSet = new Set((alreadyPaidRows || []).map((r: any) => r.membershipSlotId));

    const sessionTitle = sess.title || sess.type;

    for (const m of (approvedMembers || []) as any[]) {
      const user = m.user;
      if (!user || user.isBanned) continue;
      const unpaidSlots = (m.slots || []).filter((s: any) => !paidSet.has(s.id));
      if (unpaidSlots.length === 0) continue;

      const { data: freshUser } = await supabase
        .from("users")
        .select("id, walletBalance")
        .eq("id", user.id)
        .maybeSingle<{ id: string; walletBalance: number | string }>();
      const available = Number(freshUser?.walletBalance ?? 0);

      // Uniquement pour ceux qui ont de l'argent dans le portefeuille (> 0)
      if (available <= 0) continue;

      const totalNeeded = unpaidSlots.length * totalPerSlot;
      const allNamesList = unpaidSlots.map((s: any) => s.beneficiaryName).join(", ");
      const lang = user.preferredLang === "en" ? "en" : "fr";
      const nowIso = new Date().toISOString();

      if (available < totalNeeded) {
        const { data: alreadyWarned } = await supabase
          .from("notifications")
          .select("id")
          .eq("userId", user.id)
          .eq("tontineSessionId", sess.id)
          .eq("channel", "IN_APP")
          .eq("messageKey", "autoWalletInsufficientJMinus1")
          .gte("createdAt", cmrDayStartIso)
          .maybeSingle();

        if (!alreadyWarned) {
          const warnMsg =
            lang === "fr"
              ? `Votre solde disponible dans le Portefeuille est de ${formatXAF(available)}, impossible de cotiser automatiquement vos noms (${allNamesList}) dans « ${sessionTitle} » (${formatXAF(totalNeeded)} requis). Merci de cotiser ou de recharger votre Portefeuille.`
              : `Your available Wallet balance is ${formatXAF(available)}, unable to automatically pay your slots (${allNamesList}) in "${sessionTitle}" (${formatXAF(totalNeeded)} required). Please contribute directly or top up your Wallet.`;

          await supabase.from("notifications").insert({
            id: createId(),
            userId: user.id,
            tontineSessionId: sess.id,
            channel: "IN_APP",
            type: "CONTRIBUTION_REMINDER",
            status: "SENT",
            message: warnMsg,
            messageKey: "autoWalletInsufficientJMinus1",
            messageVars: {
              available: formatXAF(available),
              needed: formatXAF(totalNeeded),
              session: sessionTitle,
            },
            actionUrl: "/wallet",
            createdAt: nowIso,
          });

          if (user.email) {
            const insufficientSubject =
              lang === "fr"
                ? `Solde insuffisant pour votre cotisation (${sessionTitle})`
                : `Insufficient Wallet Balance (${sessionTitle})`;
            await supabase.from("notifications").insert({
              id: createId(),
              userId: user.id,
              tontineSessionId: sess.id,
              channel: "EMAIL",
              type: "ADMIN_BROADCAST",
              status: "SCHEDULED",
              scheduledAt: nowIso,
              message: `${insufficientSubject}\n\n${warnMsg}`,
              actionUrl: "/wallet",
              createdAt: nowIso,
            });
          }
          warnedInsufficientCount++;
        }
        continue;
      }

      // Solde suffisant -> débit atomique + marquage PAID de tous les noms
      const balAfter = available - totalNeeded;
      const { data: debited, error: debitErr } = await supabase
        .from("users")
        .update({ walletBalance: balAfter })
        .eq("id", user.id)
        .eq("walletBalance", freshUser!.walletBalance)
        .select("id");

      if (debitErr) {
        console.error("[tontine-cron] autoWallet debit error:", debitErr);
        errors.push(`debit:${user.id}:${debitErr.message}`);
        continue;
      }
      if (!debited || debited.length === 0) continue;

      const ref = `AUTO-${createId().slice(-10).toUpperCase()}`;
      const { error: wtErr } = await supabase.from("wallet_transactions").insert({
        id: createId(),
        userId: user.id,
        amount: totalNeeded,
        fee: 0,
        balanceBefore: available,
        balanceAfter: balAfter,
        reference: ref,
        status: "COMPLETED",
        type: "CONTRIBUTION",
        description: `Cotisation automatique Portefeuille J-1 · ${sessionTitle} (${allNamesList})`,
        metadata: {
          tontineSessionId: sess.id,
          slotIds: unpaidSlots.map((s: any) => s.id),
          dueDate: dueDateIso,
          autoDebit: true,
        },
        createdAt: nowIso,
      });
      if (wtErr) {
        console.error("[tontine-cron] autoWallet wallet_transactions error:", wtErr);
        errors.push(`wt:${user.id}:${wtErr.message}`);
      }

      for (const s of unpaidSlots as any[]) {
        const { data: existingContrib } = await supabase
          .from("contributions")
          .select("id")
          .eq("membershipSlotId", s.id)
          .eq("dueDate", dueDateIso)
          .maybeSingle<{ id: string }>();

        const payload = {
          amountPaid: amount,
          feePaid: fee,
          finePaid: 0,
          status: "PAID",
          paidAt: nowIso,
          payerPhone: "DIVA_WALLET_AUTO",
          providerFeeAmount: 0,
          providerShareAmount: 0,
          presidentFeeShareAmount: 0,
          failureReason: null,
          updatedAt: nowIso,
        };

        const { error: contribErr } = existingContrib
          ? await supabase.from("contributions").update(payload).eq("id", existingContrib.id)
          : await supabase.from("contributions").insert({
              id: createId(),
              membershipSlotId: s.id,
              dueDate: dueDateIso,
              ...payload,
              createdAt: nowIso,
            });
        if (contribErr) {
          console.error("[tontine-cron] autoWallet contribution write error:", contribErr);
          errors.push(`contrib:${s.id}:${contribErr.message}`);
        }
      }

      await supabase.from("audit_logs").insert({
        id: createId(),
        actorId: user.id,
        action: "auto_wallet_contribution_j_minus_1",
        targetType: "TontineSession",
        targetId: sess.id,
        tontineSessionId: sess.id,
        status: "SUCCESS",
        metadata: { reference: ref, amount: totalNeeded, slotCount: unpaidSlots.length },
        createdAt: nowIso,
      });

      const okMsg =
        lang === "fr"
          ? `Cotisation automatique effectuée depuis votre Portefeuille (0 % frais) : ${allNamesList} (${sessionTitle}) — Montant prélevé : ${formatXAF(totalNeeded)}. Nouveau solde : ${formatXAF(balAfter)}.`
          : `Automatic contribution paid from your Wallet (0% fee): ${allNamesList} (${sessionTitle}) — Amount: ${formatXAF(totalNeeded)}. New balance: ${formatXAF(balAfter)}.`;

      await supabase.from("notifications").insert({
        id: createId(),
        userId: user.id,
        tontineSessionId: sess.id,
        channel: "IN_APP",
        type: "PAYMENT_SUCCESS",
        status: "SENT",
        message: okMsg,
        actionUrl: `/sessions/${sess.id}`,
        createdAt: nowIso,
      });

      if (user.email) {
        const emailSubject =
          lang === "fr"
            ? `Cotisation automatique effectuée (${formatXAF(totalNeeded)})`
            : `Automatic Contribution Paid (${formatXAF(totalNeeded)})`;
        await supabase.from("notifications").insert({
          id: createId(),
          userId: user.id,
          tontineSessionId: sess.id,
          channel: "EMAIL",
          type: "ADMIN_BROADCAST",
          status: "SCHEDULED",
          scheduledAt: nowIso,
          message: `${emailSubject}\n\n${okMsg}`,
          actionUrl: `/sessions/${sess.id}`,
          createdAt: nowIso,
        });
      }

      paidSlotsCount += unpaidSlots.length;
    }
  }

  return {
    checkedSessions: (activeSessions || []).length,
    eligibleSessionsJMinus1,
    paidSlotsCount,
    warnedInsufficientCount,
    errors,
  };
}

export async function runAutoWalletTask(
  supabase: SupabaseClient,
  now = new Date(),
): Promise<TaskResult> {
  try {
    const details = await runAutoWalletJMinus1Task(supabase, now);
    return {
      task: "auto-wallet",
      ok: details.errors.length === 0,
      checkedAt: now.toISOString(),
      details,
    };
  } catch (err) {
    return {
      task: "auto-wallet",
      ok: false,
      checkedAt: now.toISOString(),
      details: {},
      error: err instanceof Error ? err.message : "auto-wallet error",
    };
  }
}

// ---------------------------------------------------------------------------
// 1. TÂCHE : Rappel du tour de cagnotte (J-1) & Cotisation en avance (J-3, J-2, J-1)
// Horaires prévus : 07:00 UTC (08:00 WAT)
// ---------------------------------------------------------------------------
export async function runTurnReminderTask(
  supabase: SupabaseClient,
  now = new Date(),
): Promise<TaskResult> {
  const autoWallet = await runAutoWalletJMinus1Task(supabase, now).catch((err) => {
    console.error("[tontine-cron] autoWallet J-1 error:", err);
    return { paidSlotsCount: 0, warnedInsufficientCount: 0 };
  });
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const tomorrowKeyIso = toDueDateKey(tomorrow).toISOString();
  let turnBeneficiariesNotified = 0;
  let advanceRemindersSent = 0;

  const { data: activeSessions, error: sessErr } = await supabase
    .from("tontine_sessions")
    .select("id, title, type, amount, fee, startDate, status, isPrivate, privateApprovalStatus, privateAdditionalFeePayoutPct")
    .eq("status", "ACTIVE")
    .eq("isPaused", false)
    .is("softDeletedAt", null);

  if (sessErr) {
    return {
      task: "turn-reminder",
      ok: false,
      checkedAt: now.toISOString(),
      details: { autoWallet },
      error: sessErr.message,
    };
  }

  for (const session of activeSessions || []) {
    if (session.isPrivate && session.privateApprovalStatus !== "APPROVED") continue;
    const sessionTitle = session.title || session.type;

    // --- A. Bénéficiaire de la cagnotte de demain ---
    let slotsQuery = supabase
      .from("membership_slots")
      .select(`
        id,
        officialPosition,
        ballDrawn,
        beneficiaryName,
        membership:memberships!inner(
          id,
          userId,
          tontineSessionId,
          status,
          user:users!inner(id, name, email, preferredLang)
        ),
        payouts(id)
      `)
      .eq("membership.tontineSessionId", session.id)
      .eq("membership.status", "APPROVED")
      .not("officialPosition", "is", null);

    if (!session.isPrivate) {
      slotsQuery = slotsQuery.not("ballDrawn", "is", null);
    }

    const { data: designatedSlots } = await slotsQuery.order("officialPosition", { ascending: true });

    const openSlot = (designatedSlots || []).find(
      (s: any) => !s.payouts || s.payouts.length === 0,
    );

    if (openSlot && openSlot.officialPosition && session.startDate) {
      const estimatedDate = getCycleDateForRound(
        session.type as TontineType,
        new Date(session.startDate),
        openSlot.officialPosition,
      );

      if (toDueDateKey(estimatedDate).toISOString() === tomorrowKeyIso) {
        // Déduplication via turn_reminder_logs
        const { data: existingLog } = await supabase
          .from("turn_reminder_logs")
          .select("id")
          .eq("membershipSlotId", openSlot.id)
          .eq("estimatedDate", tomorrowKeyIso)
          .maybeSingle();

        if (!existingLog) {
          const logId = createId();
          await supabase.from("turn_reminder_logs").insert({
            id: logId,
            membershipSlotId: openSlot.id,
            estimatedDate: tomorrowKeyIso,
            sentAt: new Date().toISOString(),
          });

          // Compter le nombre de parts approuvées pour estimer le pot (inclut part frais public 25% ou privé %)
          const { count: totalApprovedSlots } = await supabase
            .from("membership_slots")
            .select("id, membership:memberships!inner(tontineSessionId, status)", {
              count: "exact",
              head: true,
            })
            .eq("membership.tontineSessionId", session.id)
            .eq("membership.status", "APPROVED");

          const feeRatio = session.isPrivate
            ? Math.max(0, Math.min(100, Math.round(Number(session.privateAdditionalFeePayoutPct ?? 100)))) / 100
            : 0.25;
          const potEstimate = Math.round(
            (totalApprovedSlots || 1) * (Number(session.amount) + feeRatio * Number(session.fee || 0)),
          );
          const lang = openSlot.membership?.user?.preferredLang === "en" ? "en" : "fr";
          const rawName = openSlot.membership?.user?.name || "Membre";
          const firstName = rawName.trim().split(/\s+/)[0] || rawName;

          const msg = renderTurnReminderTomorrowMessage(
            lang,
            firstName,
            sessionTitle,
            potEstimate,
            openSlot.officialPosition,
          );

          await supabase.from("notifications").insert({
            id: createId(),
            userId: openSlot.membership.userId,
            tontineSessionId: session.id,
            membershipSlotId: openSlot.id,
            channel: "IN_APP",
            type: "TURN_REMINDER_TOMORROW",
            status: "SENT",
            message: msg,
            messageKey: "waPayoutTurn",
            messageVars: {
              name: firstName,
              amount: formatXAF(potEstimate),
              cotisation: sessionTitle,
              position: String(openSlot.officialPosition),
            },
            actionUrl: `/sessions/${session.id}`,
            createdAt: new Date().toISOString(),
          });

          if (openSlot.membership?.user?.email) {
            await supabase.from("notifications").insert({
              id: createId(),
              userId: openSlot.membership.userId,
              tontineSessionId: session.id,
              membershipSlotId: openSlot.id,
              channel: "EMAIL",
              type: "TURN_REMINDER_TOMORROW",
              status: "SCHEDULED",
              scheduledAt: new Date().toISOString(),
              message: msg,
              actionUrl: `/sessions/${session.id}`,
              createdAt: new Date().toISOString(),
            });
          }

          turnBeneficiariesNotified++;
        }
      }
    }

    // --- A2. Notification "semaine de bouffe" le jour même si tous les noms n'ont pas encore cotisé ---
    if (isContributionDay(session.type as TontineType, now)) {
      const todayKeyIso = toDueDateKey(now).toISOString();
      const todayOpenSlot = (designatedSlots || []).find((s: any) => {
        if (s.payouts && s.payouts.length > 0) return false;
        if (!s.officialPosition || !session.startDate) return false;
        const estDate = getCycleDateForRound(
          session.type as TontineType,
          new Date(session.startDate),
          s.officialPosition,
        );
        return toDueDateKey(estDate).toISOString() === todayKeyIso;
      });

      if (todayOpenSlot) {
        const { data: allApproved } = await supabase
          .from("membership_slots")
          .select("id, membership:memberships!inner(tontineSessionId, status)")
          .eq("membership.tontineSessionId", session.id)
          .eq("membership.status", "APPROVED");
        const approvedIds = (allApproved || []).map((x: any) => x.id);

        if (approvedIds.length > 0) {
          const { count: paidToday } = await supabase
            .from("contributions")
            .select("id", { count: "exact", head: true })
            .in("membershipSlotId", approvedIds)
            .eq("dueDate", todayKeyIso)
            .eq("status", "PAID");

          if ((paidToday || 0) < approvedIds.length) {
            const { data: existingTodayLog } = await supabase
              .from("turn_reminder_logs")
              .select("id")
              .eq("membershipSlotId", todayOpenSlot.id)
              .eq("estimatedDate", todayKeyIso)
              .maybeSingle();

            if (!existingTodayLog) {
              await supabase.from("turn_reminder_logs").insert({
                id: createId(),
                membershipSlotId: todayOpenSlot.id,
                estimatedDate: todayKeyIso,
                sentAt: new Date().toISOString(),
              });

              const lang = todayOpenSlot.membership?.user?.preferredLang === "en" ? "en" : "fr";
              const msg = renderWeeklyTurnPendingMessage(
                lang,
                sessionTitle,
                todayOpenSlot.beneficiaryName || "—",
                todayOpenSlot.officialPosition || 1,
                todayOpenSlot.membership?.user?.name || undefined,
              );

              await supabase.from("notifications").insert({
                id: createId(),
                userId: todayOpenSlot.membership.userId,
                tontineSessionId: session.id,
                membershipSlotId: todayOpenSlot.id,
                channel: "IN_APP",
                type: "WEEKLY_TURN_PENDING",
                status: "SENT",
                message: msg,
                actionUrl: `/sessions/${session.id}`,
                createdAt: new Date().toISOString(),
              });

              if (todayOpenSlot.membership?.user?.email) {
                await supabase.from("notifications").insert({
                  id: createId(),
                  userId: todayOpenSlot.membership.userId,
                  tontineSessionId: session.id,
                  membershipSlotId: todayOpenSlot.id,
                  channel: "EMAIL",
                  type: "WEEKLY_TURN_PENDING",
                  status: "SCHEDULED",
                  scheduledAt: new Date().toISOString(),
                  message: msg,
                  actionUrl: `/sessions/${session.id}`,
                  createdAt: new Date().toISOString(),
                });
              }

              turnBeneficiariesNotified++;
            }
          }
        }
      }
    }

    // --- B. Rappels de cotisation anticipés (J-3, J-2, J-1) ---
    try {
      const nextDue = getNextDueDate(session.type as TontineType, now);
      const diffMs = toDueDateKey(nextDue).getTime() - toDueDateKey(now).getTime();
      const diffDays = Math.round(diffMs / (24 * 60 * 60 * 1000));

      if (diffDays >= 1 && diffDays <= 3) {
        const nextDueIso = toDueDateKey(nextDue).toISOString();
        const { data: unpaidSlots } = await supabase
          .from("membership_slots")
          .select(`
            id,
            beneficiaryName,
            membership:memberships!inner(
              id,
              userId,
              tontineSessionId,
              status,
              user:users!inner(id, name, email, preferredLang)
            ),
            contributions(id, status, dueDate)
          `)
          .eq("membership.tontineSessionId", session.id)
          .eq("membership.status", "APPROVED");

        const memberUnpaidMap = new Map<string, any>();
        for (const slot of unpaidSlots || []) {
          const hasPaid = (slot.contributions || []).some(
            (c: any) =>
              c.status === "PAID" &&
              toDueDateKey(new Date(c.dueDate)).toISOString() === nextDueIso,
          );
          if (!hasPaid) {
            const userId = slot.membership.userId;
            if (!memberUnpaidMap.has(userId)) {
              memberUnpaidMap.set(userId, slot);
            }
          }
        }

        const totalAmount = Number(session.amount) + Number(session.fee);

        for (const [userId, slot] of memberUnpaidMap.entries()) {
          // Déduplication : 1 seul rappel de cotisation par membre et par jour d'échéance
          const { data: existingNotif } = await supabase
            .from("notifications")
            .select("id")
            .eq("userId", userId)
            .eq("tontineSessionId", session.id)
            .eq("type", "CONTRIBUTION_REMINDER")
            .gte(
              "createdAt",
              new Date(Date.now() - 20 * 60 * 60 * 1000).toISOString(),
            )
            .limit(1);

          if (!existingNotif || existingNotif.length === 0) {
            const lang = slot.membership?.user?.preferredLang === "en" ? "en" : "fr";
            const rawName = slot.membership?.user?.name || "Membre";
            const firstName = rawName.trim().split(/\s+/)[0] || rawName;
            const msg = renderAdvanceReminderMessage(
              lang,
              firstName,
              sessionTitle,
              totalAmount,
              diffDays,
            );

            await supabase.from("notifications").insert({
              id: createId(),
              userId,
              tontineSessionId: session.id,
              membershipSlotId: slot.id,
              channel: "IN_APP",
              type: "CONTRIBUTION_REMINDER",
              status: "SENT",
              message: msg,
              messageKey: "contributionReminderMessage",
              messageVars: {
                name: firstName,
                amount: formatXAF(totalAmount),
                cotisation: sessionTitle,
              },
              actionUrl: `/sessions/${session.id}`,
              createdAt: new Date().toISOString(),
            });

            advanceRemindersSent++;
          }
        }
      }
    } catch (_err) {
      // Ignorer si la date d'échéance ne peut pas être calculée
    }
  }

  return {
    task: "turn-reminder",
    ok: true,
    checkedAt: now.toISOString(),
    details: {
      autoWallet,
      turnBeneficiariesNotified,
      advanceRemindersSent,
    },
  };
}

// ---------------------------------------------------------------------------
// Helper commun pour les rappels d'échéance (J-1, Midi, Urgent)
// ---------------------------------------------------------------------------
async function processDueReminders(
  supabase: SupabaseClient,
  now: Date,
  options: {
    logType: "REMINDER_EVE" | "REMINDER_NOON" | "REMINDER_URGENT";
    messageKey: string;
    isTomorrow: boolean;
    renderMessage: (
      lang: string,
      name: string,
      amount: number,
      title: string,
    ) => string;
  },
): Promise<number> {
  const targetDate = options.isTomorrow
    ? new Date(now.getTime() + 24 * 60 * 60 * 1000)
    : now;
  const targetDueDateKey = toDueDateKey(targetDate);
  const targetDueDateIso = targetDueDateKey.toISOString();
  let totalSent = 0;

  for (const type of ALL_TONTINE_TYPES) {
    if (!isContributionDay(type, targetDate)) continue;

    const { data: sessions } = await supabase
      .from("tontine_sessions")
      .select("id, title, type, amount, fee")
      .eq("type", type)
      .eq("status", "ACTIVE");

    for (const session of sessions || []) {
      const sessionTitle = session.title || session.type;
      const totalAmount = Number(session.amount) + Number(session.fee);

      const { data: approvedSlots } = await supabase
        .from("membership_slots")
        .select(`
          id,
          beneficiaryName,
          membership:memberships!inner(
            id,
            userId,
            tontineSessionId,
            status,
            user:users!inner(id, name, email, preferredLang)
          ),
          contributions(id, status, dueDate)
        `)
        .eq("membership.tontineSessionId", session.id)
        .eq("membership.status", "APPROVED");

      const unpaidByUser = new Map<string, any>();
      for (const slot of approvedSlots || []) {
        const hasPaid = (slot.contributions || []).some(
          (c: any) =>
            c.status === "PAID" &&
            toDueDateKey(new Date(c.dueDate)).toISOString() === targetDueDateIso,
        );
        if (!hasPaid) {
          const userId = slot.membership.userId;
          if (!unpaidByUser.has(userId)) {
            unpaidByUser.set(userId, slot);
          }
        }
      }

      for (const [userId, slot] of unpaidByUser.entries()) {
        // Enregistrement dans notification_logs (déduplication stricte par cycle)
        const logId = createId();
        const { error: insertLogErr } = await supabase
          .from("notification_logs")
          .insert({
            id: logId,
            userId,
            tontineSessionId: session.id,
            dueDate: targetDueDateIso,
            type: options.logType,
            sentAt: new Date().toISOString(),
          });

        if (insertLogErr) {
          // Déjà envoyé pour ce cycle
          continue;
        }

        const lang = slot.membership?.user?.preferredLang === "en" ? "en" : "fr";
        const rawName = slot.membership?.user?.name || "Membre";
        const firstName = rawName.trim().split(/\s+/)[0] || rawName;
        const msg = options.renderMessage(
          lang,
          firstName,
          totalAmount,
          sessionTitle,
        );

        // 1. Notification In-App
        await supabase.from("notifications").insert({
          id: createId(),
          userId,
          tontineSessionId: session.id,
          membershipSlotId: slot.id,
          channel: "IN_APP",
          type: "CONTRIBUTION_REMINDER",
          status: "SENT",
          message: msg,
          messageKey: options.messageKey,
          messageVars: {
            name: firstName,
            amount: formatXAF(totalAmount),
            cotisation: sessionTitle,
          },
          actionUrl: `/sessions/${session.id}`,
          createdAt: new Date().toISOString(),
        });

        // 2. Notification Email programmée
        if (slot.membership?.user?.email) {
          await supabase.from("notifications").insert({
            id: createId(),
            userId,
            tontineSessionId: session.id,
            membershipSlotId: slot.id,
            channel: "EMAIL",
            type: "CONTRIBUTION_REMINDER",
            status: "SCHEDULED",
            scheduledAt: new Date().toISOString(),
            message: msg,
            actionUrl: `/sessions/${session.id}`,
            createdAt: new Date().toISOString(),
          });
        }

        totalSent++;
      }
    }
  }

  return totalSent;
}

// ---------------------------------------------------------------------------
// 2. TÂCHE : Rappel J-1 (09:00 UTC / 10:00 WAT)
// ---------------------------------------------------------------------------
export async function runReminderEveTask(
  supabase: SupabaseClient,
  now = new Date(),
): Promise<TaskResult> {
  const autoWallet = await runAutoWalletJMinus1Task(supabase, now).catch((err) => {
    console.error("[tontine-cron] reminder-eve autoWallet error:", err);
    return { checkedSessions: 0, eligibleSessionsJMinus1: 0, paidSlotsCount: 0, warnedInsufficientCount: 0, errors: [] };
  });
  const sent = await processDueReminders(supabase, now, {
    logType: "REMINDER_EVE",
    messageKey: "waReminderEve",
    isTomorrow: true,
    renderMessage: renderReminderEveMessage,
  });

  return {
    task: "reminder-eve",
    ok: true,
    checkedAt: now.toISOString(),
    details: { autoWallet, sent },
  };
}

// ---------------------------------------------------------------------------
// 3. TÂCHE : Rappel Midi (11:00 UTC / 12:00 WAT)
// ---------------------------------------------------------------------------
export async function runReminderNoonTask(
  supabase: SupabaseClient,
  now = new Date(),
): Promise<TaskResult> {
  const sent = await processDueReminders(supabase, now, {
    logType: "REMINDER_NOON",
    messageKey: "waReminderNoon",
    isTomorrow: false,
    renderMessage: renderReminderNoonMessage,
  });

  return {
    task: "reminder-noon",
    ok: true,
    checkedAt: now.toISOString(),
    details: { sent },
  };
}

// ---------------------------------------------------------------------------
// 4. TÂCHE : Rappel Urgent 17h (16:00 UTC / 17:00 WAT)
// ---------------------------------------------------------------------------
export async function runReminderUrgentTask(
  supabase: SupabaseClient,
  now = new Date(),
): Promise<TaskResult> {
  const sent = await processDueReminders(supabase, now, {
    logType: "REMINDER_URGENT",
    messageKey: "waReminderUrgent",
    isTomorrow: false,
    renderMessage: renderReminderUrgentMessage,
  });

  return {
    task: "reminder-urgent",
    ok: true,
    checkedAt: now.toISOString(),
    details: { sent },
  };
}

// ---------------------------------------------------------------------------
// 5. TÂCHE : Tour de table / Cagnotte débloquée (17:30 UTC / 18:30 WAT)
// ---------------------------------------------------------------------------
export async function runFoodTurnTask(
  supabase: SupabaseClient,
  now = new Date(),
): Promise<TaskResult> {
  let notifiedCount = 0;

  for (const type of ALL_TONTINE_TYPES) {
    if (!isContributionDay(type, now)) continue;
    const dueDate = toDueDateKey(now);
    const dueDateIso = dueDate.toISOString();

    if (!isPayoutInfoUnlockTime(dueDate, now)) continue;

    const { data: sessions } = await supabase
      .from("tontine_sessions")
      .select("id, title, type, amount, fee, startDate, isPrivate, privateApprovalStatus, privateAdditionalFeePayoutPct, creatorId")
      .eq("type", type)
      .eq("status", "ACTIVE")
      .eq("isPaused", false)
      .is("softDeletedAt", null);

    for (const session of (sessions || []) as any[]) {
      if (session.isPrivate && session.privateApprovalStatus !== "APPROVED") continue;

      let foodSlotsQuery = supabase
        .from("membership_slots")
        .select(`
          id,
          beneficiaryName,
          officialPosition,
          ballDrawn,
          membership:memberships!inner(
            id,
            userId,
            tontineSessionId,
            status,
            user:users!inner(id, name, email, preferredLang)
          ),
          payouts(id)
        `)
        .eq("membership.tontineSessionId", session.id)
        .eq("membership.status", "APPROVED")
        .not("officialPosition", "is", null);

      if (!session.isPrivate) {
        foodSlotsQuery = foodSlotsQuery.not("ballDrawn", "is", null);
      }

      const { data: designatedSlots } = await foodSlotsQuery.order("officialPosition", { ascending: true });
      if (!designatedSlots || designatedSlots.length === 0) continue;

      const { data: existingPayout } = await supabase
        .from("payouts")
        .select("id, status, releasedAt, membershipSlotId")
        .eq("tontineSessionId", session.id)
        .eq("dueDate", dueDateIso)
        .maybeSingle<{ id: string; status: string; releasedAt: string | null; membershipSlotId: string }>();

      let winnerSlot: any = existingPayout?.membershipSlotId
        ? designatedSlots.find((s: any) => s.id === existingPayout.membershipSlotId)
        : null;

      if (!winnerSlot && session.startDate) {
        for (let r = 1; r <= designatedSlots.length + 5; r++) {
          const rDate = getCycleDateForRound(type, new Date(session.startDate), r);
          if (toDueDateKey(rDate).toISOString() === dueDateIso) {
            winnerSlot = designatedSlots.find((s: any) => s.officialPosition === r) ?? null;
            break;
          }
        }
      }

      if (!winnerSlot) {
        winnerSlot = designatedSlots.find((s: any) => !s.payouts || s.payouts.length === 0);
      }

      if (!winnerSlot) continue;

      // Récupérer toutes les parts approuvées
      const { data: allSlots } = await supabase
        .from("membership_slots")
        .select("id, membership:memberships!inner(tontineSessionId, status)")
        .eq("membership.tontineSessionId", session.id)
        .eq("membership.status", "APPROVED");

      const slotIds = (allSlots || []).map((s: any) => s.id);
      if (slotIds.length === 0) continue;

      const dueStart = new Date(dueDate.getTime() - 12 * 3600 * 1000).toISOString();
      const dueEnd = new Date(dueDate.getTime() + 36 * 3600 * 1000).toISOString();
      const { data: paidContribs } = await supabase
        .from("contributions")
        .select("id, membershipSlotId, amountPaid, feePaid")
        .in("membershipSlotId", slotIds)
        .gte("dueDate", dueStart)
        .lte("dueDate", dueEnd)
        .eq("status", "PAID");

      const paidBySlot = new Map<string, { amountPaid: number; feePaid: number }>();
      for (const c of (paidContribs || []) as { membershipSlotId: string; amountPaid: number | string; feePaid: number | string }[]) {
        if (!paidBySlot.has(c.membershipSlotId)) {
          paidBySlot.set(c.membershipSlotId, {
            amountPaid: Number(c.amountPaid || 0),
            feePaid: Number(c.feePaid || 0),
          });
        }
      }

      const paidCount = paidBySlot.size;
      const totalSlots = slotIds.length;
      const allPaid = paidCount >= totalSlots;
      const cutoffPassed = now.getTime() >= getCutoffInstant(dueDate).getTime();

      if (!allPaid && !cutoffPassed) {
        continue;
      }

      const alreadyReleased = Boolean(
        existingPayout &&
          (existingPayout.status === "CONFIRMED" ||
            existingPayout.status === "RELEASED" ||
            existingPayout.releasedAt),
      );

      if (!alreadyReleased) {
        let paidAmount = 0;
        let paidFees = 0;
        for (const item of paidBySlot.values()) {
          paidAmount += item.amountPaid;
          paidFees += item.feePaid;
        }
        const feeRatio = session.isPrivate
          ? Math.max(0, Math.min(100, Math.round(Number(session.privateAdditionalFeePayoutPct ?? 100)))) / 100
          : 0.25;
        const collectedBeneficiaryFee = Math.round(paidFees * feeRatio);
        const collectedCreatorFee = session.isPrivate
          ? Math.max(0, Math.round(paidFees) - collectedBeneficiaryFee)
          : 0;
        const collectedPot = Math.round(paidAmount) + collectedBeneficiaryFee;
        const expectedBeneficiaryFeeTotal = Math.round(totalSlots * Number(session.fee || 0) * feeRatio);
        const expectedTotalPot = Math.round(totalSlots * Number(session.amount || 0)) + expectedBeneficiaryFeeTotal;
        const remainingExpected = allPaid ? 0 : Math.max(0, expectedTotalPot - collectedPot);
        const unpaidCount = Math.max(0, totalSlots - paidCount);

        const targetPayoutId = existingPayout?.id ?? createId();
        const nowIso = new Date().toISOString();
        const targetStatus = allPaid ? "CONFIRMED" : "RELEASED";

        // 1. Réclamer/créer le payout EN PREMIER pour éviter toute double déduction de prêt en concurrence
        let payoutClaimed = false;
        if (existingPayout) {
          const { data: updP } = await supabase
            .from("payouts")
            .update({
              payoutPhone: "DIVA_WALLET",
              payoutAccountName: winnerSlot.membership.user?.name || "Membre",
              status: targetStatus,
              pot: collectedPot,
              deducted: 0,
              netPayout: collectedPot,
              releasedAt: nowIso,
              memberConfirmedAt: allPaid ? nowIso : null,
              confirmedByAdmin: allPaid,
            })
            .eq("id", existingPayout.id)
            .eq("status", "DETAILS_SUBMITTED")
            .select("id");
          payoutClaimed = Boolean(updP && updP.length > 0);
        } else {
          const { error: insPErr } = await supabase.from("payouts").insert({
            id: targetPayoutId,
            tontineSessionId: session.id,
            membershipSlotId: winnerSlot.id,
            dueDate: dueDateIso,
            payoutPhone: "DIVA_WALLET",
            payoutAccountName: winnerSlot.membership.user?.name || "Membre",
            status: targetStatus,
            pot: collectedPot,
            deducted: 0,
            netPayout: collectedPot,
            detailsSubmittedAt: nowIso,
            releasedAt: nowIso,
            memberConfirmedAt: allPaid ? nowIso : null,
            confirmedByAdmin: allPaid,
          });
          payoutClaimed = !insPErr;
        }

        if (!payoutClaimed) {
          continue;
        }

        // 2. Déduction éventuelle des prêts actifs/en retard uniquement après verrouillage du payout
        let remainingPot = collectedPot;
        let totalLoanDeducted = 0;
        const { data: openLoans } = await supabase
          .from("loans")
          .select("id, totalDue, totalPaid")
          .eq("userId", winnerSlot.membership.userId)
          .in("status", ["ACTIVE", "OVERDUE"])
          .order("createdAt", { ascending: true });

        for (const loan of (openLoans || []) as { id: string; totalDue: number | string; totalPaid: number | string | null }[]) {
          if (remainingPot <= 0) break;
          const totalDue = Number(loan.totalDue || 0);
          const alreadyPaid = Number(loan.totalPaid || 0);
          const remDue = Math.max(0, totalDue - alreadyPaid);
          if (remDue <= 0) continue;
          const dedNow = Math.min(remainingPot, remDue);
          const newTotalPaid = alreadyPaid + dedNow;
          const fullySettled = newTotalPaid >= totalDue;

          await supabase
            .from("loans")
            .update({
              totalPaid: newTotalPaid,
              status: fullySettled ? "DEDUCTED_FROM_POT" : "OVERDUE",
              deductedFromPayoutId: targetPayoutId,
              ...(fullySettled ? { repaidAt: nowIso } : {}),
            })
            .eq("id", loan.id);

          await supabase.from("wallet_transactions").insert({
            id: createId(),
            userId: winnerSlot.membership.userId,
            amount: dedNow,
            fee: 0,
            reference: `LOAN-${createId().slice(-10).toUpperCase()}`,
            status: "COMPLETED",
            type: "LOAN_REPAYMENT",
            description: `Prélèvement automatique à la source sur cagnotte (Prêt #${loan.id.slice(-6).toUpperCase()})`,
            metadata: { loanId: loan.id, payoutId: targetPayoutId, fullySettled },
            createdAt: nowIso,
          });

          remainingPot -= dedNow;
          totalLoanDeducted += dedNow;
        }

        const finalNetPayout = Math.max(0, remainingPot);
        if (totalLoanDeducted > 0) {
          await supabase
            .from("payouts")
            .update({ deducted: totalLoanDeducted, netPayout: finalNetPayout })
            .eq("id", targetPayoutId);
        }

        if (session.isPrivate && session.creatorId && collectedCreatorFee > 0) {
          for (let attempt = 0; attempt < 5; attempt++) {
            const { data: creatorRow } = await supabase
              .from("users")
              .select("id, walletBalance")
              .eq("id", session.creatorId)
              .maybeSingle<{ id: string; walletBalance: number | string }>();
            if (!creatorRow) break;
            const cBefore = Number(creatorRow.walletBalance ?? 0);
            const cAfter = cBefore + collectedCreatorFee;
            const { data: updC } = await supabase
              .from("users")
              .update({ walletBalance: cAfter })
              .eq("id", session.creatorId)
              .eq("walletBalance", creatorRow.walletBalance)
              .select("id");
            if (updC && updC.length > 0) {
              await supabase.from("wallet_transactions").insert({
                id: createId(),
                userId: session.creatorId,
                amount: collectedCreatorFee,
                fee: 0,
                balanceBefore: cBefore,
                balanceAfter: cAfter,
                reference: `CRFEE-${createId().slice(-9).toUpperCase()}`,
                status: "COMPLETED",
                type: "PAYOUT",
                description: `Part gestionnaire frais additionnels (${session.title || session.type} · ${winnerSlot.beneficiaryName})`,
                metadata: {
                  payoutId: targetPayoutId,
                  role: "CREATOR_FEE",
                  stage: allPaid ? "FULL" : "PARTIAL_18H31",
                  tontineSessionId: session.id,
                },
                createdAt: nowIso,
              });
              break;
            }
          }
        }

        if (payoutClaimed && finalNetPayout > 0) {
          for (let attempt = 0; attempt < 5; attempt++) {
            const { data: userRow } = await supabase
              .from("users")
              .select("id, walletBalance")
              .eq("id", winnerSlot.membership.userId)
              .maybeSingle<{ id: string; walletBalance: number | string }>();
            if (!userRow) break;
            const balBefore = Number(userRow.walletBalance ?? 0);
            const balAfter = balBefore + finalNetPayout;
            const { data: updU } = await supabase
              .from("users")
              .update({ walletBalance: balAfter })
              .eq("id", winnerSlot.membership.userId)
              .eq("walletBalance", userRow.walletBalance)
              .select("id");
            if (updU && updU.length > 0) {
              await supabase.from("wallet_transactions").insert({
                id: createId(),
                userId: winnerSlot.membership.userId,
                amount: finalNetPayout,
                fee: 0,
                balanceBefore: balBefore,
                balanceAfter: balAfter,
                reference: `PAY-${createId().slice(-10).toUpperCase()}`,
                status: "COMPLETED",
                type: "PAYOUT",
                description: allPaid
                  ? `Bouffe créditée sur compte principal (${session.title || session.type})`
                  : `Bouffe (1er versement 18h31 · ${paidCount}/${totalSlots}) (${session.title || session.type})`,
                metadata: {
                  payoutId: targetPayoutId,
                  stage: allPaid ? "FULL" : "PARTIAL_18H31",
                  pot: collectedPot,
                  expectedTotalPot,
                  remainingExpected,
                  deducted: totalLoanDeducted,
                },
                createdAt: nowIso,
              });
              break;
            }
          }
        }

        // Notification dédiée (partielle 18h31 vs complète)
        const lang = winnerSlot.membership?.user?.preferredLang === "en" ? "en" : "fr";
        const rawName = winnerSlot.membership?.user?.name || "Gagnant";
        const firstName = rawName.trim().split(/\s+/)[0] || rawName;
        const msg = allPaid
          ? renderFoodTurnMessage(lang, firstName)
          : lang === "en"
            ? `${firstName ? `Hello, ${firstName} 👋` : "Hello 👋"} 🎉 Your Wallet was credited with ${formatXAF(finalNetPayout)} (${paidCount}/${totalSlots} slots paid out of ${formatXAF(expectedTotalPot)}). Remaining expected: ${formatXAF(remainingExpected)} (${unpaidCount} late slot(s)). As soon as all latecomers pay, the remainder will be credited to you automatically.`
            : `${firstName ? `Salut, ${firstName} 👋` : "Salut 👋"} 🎉 Votre Portefeuille a été rechargé de ${formatXAF(finalNetPayout)} (pour ${paidCount}/${totalSlots} noms ayant cotisé). Il reste un montant de ${formatXAF(remainingExpected)} attendu de ${unpaidCount} nom(s) retardataire(s) sur ${formatXAF(expectedTotalPot)}. Dès qu'ils auront tous cotisé, vous serez automatiquement crédité(e) du reste !`;

        const logId = createId();
        const { error: logErr } = await supabase.from("food_turn_logs").insert({
          id: logId,
          membershipSlotId: winnerSlot.id,
          dueDate: dueDateIso,
          sentAt: nowIso,
        });

        if (!logErr) {
          await supabase.from("notifications").insert({
            id: createId(),
            userId: winnerSlot.membership.userId,
            tontineSessionId: session.id,
            membershipSlotId: winnerSlot.id,
            channel: "IN_APP",
            type: "FOOD_TURN",
            status: "SENT",
            message: msg,
            actionUrl: "/wallet",
            createdAt: nowIso,
          });

          if (winnerSlot.membership?.user?.email) {
            await supabase.from("notifications").insert({
              id: createId(),
              userId: winnerSlot.membership.userId,
              tontineSessionId: session.id,
              membershipSlotId: winnerSlot.id,
              channel: "EMAIL",
              type: "FOOD_TURN",
              status: "SCHEDULED",
              scheduledAt: nowIso,
              message: msg,
              actionUrl: "/wallet",
              createdAt: nowIso,
            });
          }

          notifiedCount++;
        }
      }
    }
  }

  return {
    task: "food-turn",
    ok: true,
    checkedAt: now.toISOString(),
    details: { notifiedCount },
  };
}

// ---------------------------------------------------------------------------
// 6. TÂCHE : Application des amendes après 18h31 (17:31 UTC / 18:31 WAT)
// ---------------------------------------------------------------------------
export async function runCheckPenaltiesTask(
  supabase: SupabaseClient,
  now = new Date(),
): Promise<TaskResult> {
  let finesIssued = 0;
  let finesUpdated = 0;

  const { data: activeSessions } = await supabase
    .from("tontine_sessions")
    .select(`
      id,
      title,
      type,
      startDate,
      fineAmountPerPeriod,
      fineIntervalHours,
      memberships:memberships!inner(
        id,
        userId,
        status,
        user:users!inner(id, name, email, preferredLang),
        slots:membership_slots(id, beneficiaryName, createdAt)
      )
    `)
    .eq("status", "ACTIVE")
    .eq("memberships.status", "APPROVED");

  for (const session of activeSessions || []) {
    if (!session.startDate) continue;

    const approvedMemberships = session.memberships || [];
    const allSlots = approvedMemberships.flatMap((m: any) => m.slots || []);
    const totalSlots = allSlots.length || 1;

    for (let round = 1; round <= totalSlots; round++) {
      const roundDueDate = getCycleDateForRound(
        session.type as TontineType,
        new Date(session.startDate),
        round,
      );

      if (roundDueDate > now) break; // Rondes futures, arrêt
      const cutoff = getCutoffInstant(roundDueDate);
      if (now < cutoff) continue; // Pas encore dépassé l'heure limite (18h31)

      const fineAmount = computeFine(session.type as TontineType, now, cutoff, {
        fineAmountPerPeriod: session.fineAmountPerPeriod
          ? Number(session.fineAmountPerPeriod)
          : null,
        fineIntervalHours: session.fineIntervalHours,
      });

      if (fineAmount <= 0) continue;
      const roundDueDateIso = toDueDateKey(roundDueDate).toISOString();

      for (const m of approvedMemberships) {
        for (const slot of m.slots || []) {
          // Ne jamais infliger d'amende rétroactive pour une échéance passée avant l'ajout du nom
          if (slot.createdAt && new Date(slot.createdAt) > cutoff) continue;

          // Vérifier si cotisation déjà payée
          const { data: contrib } = await supabase
            .from("contributions")
            .select("id, status")
            .eq("membershipSlotId", slot.id)
            .eq("dueDate", roundDueDateIso)
            .maybeSingle();

          if (contrib?.status === "PAID") continue;

          // Vérifier si amende existante
          const { data: existingFine } = await supabase
            .from("fines")
            .select("id, amount, status")
            .eq("membershipSlotId", slot.id)
            .eq("dueDate", roundDueDateIso)
            .maybeSingle();

          if (existingFine && existingFine.status !== "UNPAID") {
            // Amende déjà réglée ou déduite
            continue;
          }

          if (existingFine) {
            await supabase
              .from("fines")
              .update({
                amount: fineAmount,
                updatedAt: new Date().toISOString(),
              })
              .eq("id", existingFine.id);
            finesUpdated++;
          } else {
            const fineId = createId();
            await supabase.from("fines").insert({
              id: fineId,
              membershipSlotId: slot.id,
              dueDate: roundDueDateIso,
              amount: fineAmount,
              status: "UNPAID",
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            });
            finesIssued++;

            // Notifier le membre la première fois qu'il est en retard
            const logId = createId();
            const { error: logErr } = await supabase
              .from("notification_logs")
              .insert({
                id: logId,
                userId: m.userId,
                tontineSessionId: session.id,
                dueDate: roundDueDateIso,
                type: "FINE_NOTICE",
                sentAt: new Date().toISOString(),
              });

            if (!logErr) {
              const lang = m.user?.preferredLang === "en" ? "en" : "fr";
              const rawName = m.user?.name || "Membre";
              const firstName = rawName.trim().split(/\s+/)[0] || rawName;
              const msg = renderFineNoticeMessage(
                lang,
                firstName,
                fineAmount,
                session.title || session.type,
              );

              await supabase.from("notifications").insert({
                id: createId(),
                userId: m.userId,
                tontineSessionId: session.id,
                membershipSlotId: slot.id,
                channel: "IN_APP",
                type: "FINE_REMINDER",
                status: "SENT",
                message: msg,
                messageKey: "waFineNotice",
                messageVars: {
                  name: firstName,
                  amount: formatXAF(fineAmount),
                  cotisation: session.title || session.type,
                },
                actionUrl: "/fines",
                createdAt: new Date().toISOString(),
              });

              if (m.user?.email) {
                await supabase.from("notifications").insert({
                  id: createId(),
                  userId: m.userId,
                  tontineSessionId: session.id,
                  membershipSlotId: slot.id,
                  channel: "EMAIL",
                  type: "FINE_REMINDER",
                  status: "SCHEDULED",
                  scheduledAt: new Date().toISOString(),
                  message: msg,
                  actionUrl: "/fines",
                  createdAt: new Date().toISOString(),
                });
              }
            }
          }
        }
      }
    }
  }

  return {
    task: "check-penalties",
    ok: true,
    checkedAt: now.toISOString(),
    details: { finesIssued, finesUpdated },
  };
}

// ---------------------------------------------------------------------------
// 7. TÂCHE : File d'attente des remboursements automatiques (06:00 UTC / 07:00 WAT)
// ---------------------------------------------------------------------------
export async function runProcessRefundQueueTask(
  supabase: SupabaseClient,
  now = new Date(),
): Promise<TaskResult> {
  const { data: dueAttempts, error } = await supabase
    .from("payment_attempts")
    .select("id, amount, payerPhone, refundAttempts")
    .eq("status", "DUPLICATE_PAID")
    .or(`nextRefundAttemptAt.is.null,nextRefundAttemptAt.lte.${now.toISOString()}`)
    .limit(50);

  if (error) {
    return {
      task: "process-refund-queue",
      ok: false,
      checkedAt: now.toISOString(),
      details: {},
      error: error.message,
    };
  }

  let processed = 0;
  let escalated = 0;

  for (const attempt of dueAttempts || []) {
    const attempts = (attempt.refundAttempts || 0) + 1;
    if (attempts >= 3) {
      // Escalade en revue manuelle
      await supabase
        .from("payment_attempts")
        .update({
          status: "REFUND_FAILED_MANUAL_REVIEW",
          refundAttempts: attempts,
          lastRefundError: "Max automatic refund attempts reached (3)",
          updatedAt: new Date().toISOString(),
        })
        .eq("id", attempt.id);
      escalated++;
    } else {
      // Replanification exponentielle
      const backoffMs = 5 * 2 ** (attempts - 1) * 60_000;
      await supabase
        .from("payment_attempts")
        .update({
          refundAttempts: attempts,
          nextRefundAttemptAt: new Date(Date.now() + backoffMs).toISOString(),
          updatedAt: new Date().toISOString(),
        })
        .eq("id", attempt.id);
    }
    processed++;
  }

  return {
    task: "process-refund-queue",
    ok: true,
    checkedAt: now.toISOString(),
    details: { processed, escalated },
  };
}

// ---------------------------------------------------------------------------
// 8. TÂCHE : Relance quotidienne des retardataires bloquant la cagnotte (09:00 WAT / 08:00 UTC)
// ---------------------------------------------------------------------------
export async function runOverdueReminderTask(
  supabase: SupabaseClient,
  now = new Date(),
): Promise<TaskResult> {
  let remindersSent = 0;
  const STAGGER_MS = 3 * 60 * 1000; // 3 minutes d'écart entre chaque envoi d'email
  const twentyHoursAgo = new Date(now.getTime() - 20 * 60 * 60 * 1000).toISOString();

  const { data: activeSessions } = await supabase
    .from("tontine_sessions")
    .select(`
      id,
      title,
      type,
      startDate,
      amount,
      fee,
      memberships:memberships!inner(
        id,
        userId,
        status,
        user:users!inner(id, name, email, preferredLang),
        slots:membership_slots(id, beneficiaryName, createdAt)
      )
    `)
    .eq("status", "ACTIVE")
    .eq("memberships.status", "APPROVED");

  for (const session of activeSessions || []) {
    if (!session.startDate) continue;

    const approvedMemberships = session.memberships || [];
    const allSlots = approvedMemberships.flatMap((m: any) => m.slots || []);
    const totalSlots = allSlots.length || 1;
    const sessionTitle = session.title || session.type;
    const totalAmount = Number(session.amount) + Number(session.fee);

    // Identifier les utilisateurs ayant au moins une cotisation échue et impayée
    const overdueUsers = new Map<string, { user: any; slot: any; unpaidCount: number }>();

    for (let round = 1; round <= totalSlots; round++) {
      const roundDueDate = getCycleDateForRound(
        session.type as TontineType,
        new Date(session.startDate),
        round,
      );

      if (roundDueDate > now) break; // Rondes futures, arrêt
      const cutoff = getCutoffInstant(roundDueDate);
      if (now < cutoff) continue; // Pas encore dépassé l'heure limite (18h31)

      const roundDueDateIso = toDueDateKey(roundDueDate).toISOString();

      for (const m of approvedMemberships) {
        for (const slot of m.slots || []) {
          if (slot.createdAt && new Date(slot.createdAt) > cutoff) continue;

          const { data: contrib } = await supabase
            .from("contributions")
            .select("id, status")
            .eq("membershipSlotId", slot.id)
            .eq("dueDate", roundDueDateIso)
            .maybeSingle();

          if (contrib?.status !== "PAID") {
            const userId = m.userId;
            const existing = overdueUsers.get(userId);
            if (existing) {
              existing.unpaidCount += 1;
            } else {
              overdueUsers.set(userId, { user: m.user, slot, unpaidCount: 1 });
            }
          }
        }
      }
    }

    // Programmer les relances pour chaque retardataire (déduplication 20h + espacement 3 min)
    for (const [userId, { user, slot, unpaidCount }] of overdueUsers.entries()) {
      // Déduplication : max 1 rappel de blocage par 20h pour cette session
      const { data: recentNotifs } = await supabase
        .from("notifications")
        .select("id")
        .eq("userId", userId)
        .eq("tontineSessionId", session.id)
        .eq("type", "CONTRIBUTION_REMINDER")
        .eq("messageKey", "overdueBlockingReminderMessage")
        .gte("createdAt", twentyHoursAgo)
        .limit(1);

      if (recentNotifs && recentNotifs.length > 0) {
        continue;
      }

      const lang = user?.preferredLang === "en" ? "en" : "fr";
      const rawName = user?.name || "Membre";
      const firstName = rawName.trim().split(/\s+/)[0] || rawName;
      const effectiveAmount = totalAmount * unpaidCount;
      const msg = renderOverdueBlockingMessage(lang, firstName, sessionTitle, effectiveAmount);

      // 1. Notification In-App
      await supabase.from("notifications").insert({
        id: createId(),
        userId,
        tontineSessionId: session.id,
        membershipSlotId: slot.id,
        channel: "IN_APP",
        type: "CONTRIBUTION_REMINDER",
        status: "SENT",
        message: msg,
        messageKey: "overdueBlockingReminderMessage",
        messageVars: {
          name: firstName,
          cotisation: sessionTitle,
          amount: formatXAF(effectiveAmount),
        },
        actionUrl: `/sessions/${session.id}`,
        createdAt: new Date().toISOString(),
      });

      // 2. Notification Email programmée avec écart anti-spam (STAGGER_MS = 3 minutes)
      if (user?.email) {
        const scheduledTime = new Date(Date.now() + remindersSent * STAGGER_MS).toISOString();
        await supabase.from("notifications").insert({
          id: createId(),
          userId,
          tontineSessionId: session.id,
          membershipSlotId: slot.id,
          channel: "EMAIL",
          type: "CONTRIBUTION_REMINDER",
          status: "SCHEDULED",
          scheduledAt: scheduledTime,
          message: msg,
          actionUrl: `/sessions/${session.id}`,
          createdAt: new Date().toISOString(),
        });
      }

      // 3. Log de traçabilité
      await supabase.from("notification_logs").insert({
        id: createId(),
        userId,
        tontineSessionId: session.id,
        dueDate: new Date().toISOString(),
        type: "OVERDUE_BLOCKING",
        sentAt: new Date().toISOString(),
      });

      remindersSent++;
    }
  }

  return {
    task: "overdue-reminder",
    ok: true,
    checkedAt: now.toISOString(),
    details: { remindersSent },
  };
}

// ---------------------------------------------------------------------------
// 9. TÂCHE : Avertissement le dernier jour du cycle pour amendes impayées
// ---------------------------------------------------------------------------
export async function runLastDayFineWarningsTask(
  supabase: SupabaseClient,
  now = new Date(),
): Promise<TaskResult> {
  let warnedCount = 0;
  const todayKeyIso = toDueDateKey(now).toISOString();

  const { data: activeSessions } = await supabase
    .from("tontine_sessions")
    .select(`
      id,
      title,
      type,
      startDate,
      isPrivate,
      privateApprovalStatus,
      softDeletedAt,
      memberships:memberships!inner(
        id,
        userId,
        status,
        user:users!inner(id, name, email, preferredLang, isBanned),
        slots:membership_slots(
          id,
          officialPosition,
          ballDrawn,
          fines(id, amount, paid_amount, status)
        )
      )
    `)
    .eq("status", "ACTIVE")
    .is("softDeletedAt", null)
    .eq("memberships.status", "APPROVED");

  for (const session of (activeSessions || []) as any[]) {
    if (!session.startDate) continue;
    if (session.isPrivate && session.privateApprovalStatus !== "APPROVED") continue;

    const approvedMemberships = session.memberships || [];
    const allSlots = approvedMemberships.flatMap((m: any) => m.slots || []);
    if (allSlots.length === 0) continue;

    const allHavePos = allSlots.every((s: any) => s.officialPosition !== null && s.officialPosition > 0);
    const allHaveBalls = Boolean(session.isPrivate) || allSlots.every((s: any) => s.ballDrawn !== null);
    if (!allHavePos || !allHaveBalls) continue;

    const maxPos = Math.max(0, ...allSlots.map((s: any) => s.officialPosition || 0));
    if (maxPos <= 0) continue;

    const lastCycleDate = getCycleDateForRound(
      session.type as TontineType,
      new Date(session.startDate),
      maxPos,
    );
    if (toDueDateKey(lastCycleDate).toISOString() !== todayKeyIso) continue;

    const sessionTitle = session.title || session.type;

    for (const m of approvedMemberships) {
      if (m.user?.isBanned) continue;
      let totalUnpaid = 0;
      for (const slot of m.slots || []) {
        for (const f of slot.fines || []) {
          if (f.status === "UNPAID" || f.status === "FAILED") {
            totalUnpaid += Math.max(0, Number(f.amount || 0) - Number(f.paid_amount || 0));
          }
        }
      }
      if (totalUnpaid <= 0) continue;

      const { data: existingWarn } = await supabase
        .from("notifications")
        .select("id")
        .eq("userId", m.userId)
        .eq("tontineSessionId", session.id)
        .eq("channel", "IN_APP")
        .eq("messageKey", "lastDayUnpaidFinesWarning")
        .gte("createdAt", todayKeyIso)
        .limit(1);

      if (existingWarn && existingWarn.length > 0) continue;

      const lang = m.user?.preferredLang === "en" ? "en" : "fr";
      const rawName = m.user?.name || "Membre";
      const firstName = rawName.trim().split(/\s+/)[0] || rawName;
      const msg = renderLastDayUnpaidFinesMessage(lang, firstName, sessionTitle, totalUnpaid);

      await supabase.from("notifications").insert({
        id: createId(),
        userId: m.userId,
        tontineSessionId: session.id,
        channel: "IN_APP",
        type: "FINE_REMINDER",
        status: "SENT",
        message: msg,
        messageKey: "lastDayUnpaidFinesWarning",
        messageVars: {
          session: sessionTitle,
          amount: formatXAF(totalUnpaid),
        },
        actionUrl: "/fines",
        createdAt: new Date().toISOString(),
      });

      if (m.user?.email) {
        await supabase.from("notifications").insert({
          id: createId(),
          userId: m.userId,
          tontineSessionId: session.id,
          channel: "EMAIL",
          type: "FINE_REMINDER",
          status: "SCHEDULED",
          scheduledAt: new Date().toISOString(),
          message: msg,
          messageKey: "lastDayUnpaidFinesWarning",
          actionUrl: "/fines",
          createdAt: new Date().toISOString(),
        });
      }

      warnedCount++;
    }
  }

  return {
    task: "last-day-fine-warnings",
    ok: true,
    checkedAt: now.toISOString(),
    details: { warnedCount },
  };
}

// ---------------------------------------------------------------------------
// 10. TÂCHE : Retrait auto en fin de cycle (amendes impayées) & maintien sinon
// ---------------------------------------------------------------------------
export async function runCycleEndFinesEnforcementTask(
  supabase: SupabaseClient,
  now = new Date(),
): Promise<TaskResult> {
  let removedCount = 0;
  let retainedNotifiedCount = 0;

  const { data: sessions } = await supabase
    .from("tontine_sessions")
    .select(`
      id,
      title,
      type,
      status,
      startDate,
      validatedMembersCount,
      isPrivate,
      privateApprovalStatus,
      softDeletedAt,
      memberships:memberships!inner(
        id,
        userId,
        status,
        user:users!inner(id, name, email, preferredLang, isBanned),
        slots:membership_slots(
          id,
          officialPosition,
          ballDrawn,
          fines(id, amount, paid_amount, status)
        )
      )
    `)
    .in("status", ["ACTIVE", "CLOSED"])
    .is("softDeletedAt", null)
    .eq("memberships.status", "APPROVED");

  for (const session of (sessions || []) as any[]) {
    if (session.isPrivate && session.privateApprovalStatus !== "APPROVED") continue;
    const approvedMemberships = session.memberships || [];
    const allSlots = approvedMemberships.flatMap((m: any) => m.slots || []);
    const allHavePos = allSlots.length > 0 && allSlots.every((s: any) => s.officialPosition !== null && s.officialPosition > 0);
    const allHaveBalls = Boolean(session.isPrivate) || allSlots.every((s: any) => s.ballDrawn !== null);
    const isDrawCompleted = allHavePos && allHaveBalls;
    const maxPosition = isDrawCompleted ? Math.max(0, ...allSlots.map((s: any) => s.officialPosition || 0)) : 0;

    const isFinished = isSessionCycleFinished({
      status: session.status,
      type: session.type as TontineType,
      startDate: session.startDate ? new Date(session.startDate) : null,
      maxPosition,
      isDrawCompleted,
      now,
    });
    if (!isFinished) continue;

    const sessionTitle = session.title || session.type;
    const cycleWindowIso = session.startDate
      ? new Date(new Date(session.startDate).getTime() - 7 * 24 * 60 * 60 * 1000).toISOString()
      : new Date(0).toISOString();

    for (const m of approvedMemberships) {
      let totalUnpaid = 0;
      for (const slot of m.slots || []) {
        for (const f of slot.fines || []) {
          if (f.status === "UNPAID" || f.status === "FAILED") {
            totalUnpaid += Math.max(0, Number(f.amount || 0) - Number(f.paid_amount || 0));
          }
        }
      }

      const lang = m.user?.preferredLang === "en" ? "en" : "fr";
      const rawName = m.user?.name || "Membre";
      const firstName = rawName.trim().split(/\s+/)[0] || rawName;

      if (totalUnpaid > 0) {
        await supabase
          .from("memberships")
          .update({
            status: "REJECTED",
            rejectionReason: `AUTO_REMOVED_UNPAID_FINES: Retiré automatiquement en fin de cycle pour amendes impayées (${formatXAF(totalUnpaid)}). Régularisez vos amendes pour pouvoir réintégrer.`,
          })
          .eq("id", m.id);

        if (session.validatedMembersCount && Number(session.validatedMembersCount) > 0) {
          session.validatedMembersCount = Number(session.validatedMembersCount) - 1;
          await supabase
            .from("tontine_sessions")
            .update({ validatedMembersCount: session.validatedMembersCount })
            .eq("id", session.id);
        }

        const { data: existingNotice } = await supabase
          .from("notifications")
          .select("id")
          .eq("userId", m.userId)
          .eq("tontineSessionId", session.id)
          .eq("channel", "IN_APP")
          .eq("messageKey", "cycleEndRemovedUnpaidFines")
          .gte("createdAt", cycleWindowIso)
          .limit(1);

        if (!existingNotice || existingNotice.length === 0) {
          const msg = renderCycleEndRemovedUnpaidFinesMessage(lang, firstName, sessionTitle, totalUnpaid);
          await supabase.from("notifications").insert({
            id: createId(),
            userId: m.userId,
            tontineSessionId: session.id,
            channel: "IN_APP",
            type: "FINE_REMINDER",
            status: "SENT",
            message: msg,
            messageKey: "cycleEndRemovedUnpaidFines",
            messageVars: { session: sessionTitle, amount: formatXAF(totalUnpaid) },
            actionUrl: "/fines",
            createdAt: new Date().toISOString(),
          });
          if (m.user?.email) {
            await supabase.from("notifications").insert({
              id: createId(),
              userId: m.userId,
              tontineSessionId: session.id,
              channel: "EMAIL",
              type: "FINE_REMINDER",
              status: "SCHEDULED",
              scheduledAt: new Date().toISOString(),
              message: msg,
              messageKey: "cycleEndRemovedUnpaidFines",
              actionUrl: "/fines",
              createdAt: new Date().toISOString(),
            });
          }
        }
        removedCount++;
      } else if (!m.user?.isBanned) {
        const { data: existingNotice } = await supabase
          .from("notifications")
          .select("id")
          .eq("userId", m.userId)
          .eq("tontineSessionId", session.id)
          .eq("channel", "IN_APP")
          .eq("messageKey", "cycleEndStayOrLeave")
          .gte("createdAt", cycleWindowIso)
          .limit(1);

        if (!existingNotice || existingNotice.length === 0) {
          const msg = renderCycleEndStayOrLeaveMessage(lang, firstName, sessionTitle);
          await supabase.from("notifications").insert({
            id: createId(),
            userId: m.userId,
            tontineSessionId: session.id,
            channel: "IN_APP",
            type: "ADMIN_BROADCAST",
            status: "SENT",
            message: msg,
            messageKey: "cycleEndStayOrLeave",
            messageVars: { session: sessionTitle },
            actionUrl: `/sessions/${session.id}`,
            createdAt: new Date().toISOString(),
          });
          if (m.user?.email) {
            await supabase.from("notifications").insert({
              id: createId(),
              userId: m.userId,
              tontineSessionId: session.id,
              channel: "EMAIL",
              type: "ADMIN_BROADCAST",
              status: "SCHEDULED",
              scheduledAt: new Date().toISOString(),
              message: msg,
              messageKey: "cycleEndStayOrLeave",
              actionUrl: `/sessions/${session.id}`,
              createdAt: new Date().toISOString(),
            });
          }
          retainedNotifiedCount++;
        }
      }
    }
  }

  return {
    task: "cycle-end-fines-enforcement",
    ok: true,
    checkedAt: now.toISOString(),
    details: { removedCount, retainedNotifiedCount },
  };
}

// ---------------------------------------------------------------------------
// 11. TÂCHE : Étoiles après 6 mois consécutifs de cotisation sans amendes
// ---------------------------------------------------------------------------
function addMonthsUtcEdge(date: Date, months: number): Date {
  const targetMonth = date.getUTCMonth() + months;
  const targetYear = date.getUTCFullYear() + Math.floor(targetMonth / 12);
  const normMonth = ((targetMonth % 12) + 12) % 12;
  const maxDay = new Date(Date.UTC(targetYear, normMonth + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(
      targetYear,
      normMonth,
      Math.min(date.getUTCDate(), maxDay),
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds(),
    ),
  );
}

export async function runSixMonthStarsTask(
  supabase: SupabaseClient,
  now = new Date(),
): Promise<TaskResult> {
  let awardedCount = 0;

  const { data: candidates } = await supabase
    .from("users")
    .select("id, name, email, preferredLang, stars, isBanned")
    .eq("isBanned", false)
    .lt("stars", 5);

  for (const user of (candidates || []) as any[]) {
    let currentStars = Number(user.stars ?? 0);
    if (currentStars >= 5) continue;

    const { data: evalLogs } = await supabase
      .from("audit_logs")
      .select("metadata, createdAt")
      .eq("targetType", "User")
      .eq("targetId", user.id)
      .eq("action", "user_star_window_evaluated")
      .order("createdAt", { ascending: false })
      .limit(20);

    const evaluatedStarts = new Set<string>();
    let latestEnd: Date | null = null;
    for (const row of (evalLogs || []) as any[]) {
      const m = row.metadata || {};
      if (m.windowStart) evaluatedStarts.add(String(m.windowStart));
      if (m.windowEnd) {
        const d = new Date(m.windowEnd);
        if (!Number.isNaN(d.getTime()) && (!latestEnd || d.getTime() > latestEnd.getTime())) {
          latestEnd = d;
        }
      }
    }

    let windowStart = latestEnd;
    if (!windowStart) {
      const { data: earliestMemb } = await supabase
        .from("memberships")
        .select("joinedAt")
        .eq("userId", user.id)
        .eq("status", "APPROVED")
        .order("joinedAt", { ascending: true })
        .limit(1)
        .maybeSingle<{ joinedAt: string }>();
      if (!earliestMemb) continue;

      if (currentStars > 0) {
        const { data: lastAward } = await supabase
          .from("audit_logs")
          .select("createdAt")
          .eq("targetType", "User")
          .eq("targetId", user.id)
          .in("action", [
            "user_stars_awarded_cycle_completed",
            "user_stars_manually_updated",
            "user_stars_awarded_six_months",
          ])
          .order("createdAt", { ascending: false })
          .limit(1)
          .maybeSingle<{ createdAt: string }>();
        windowStart = lastAward?.createdAt ? new Date(lastAward.createdAt) : now;
      } else {
        windowStart = new Date(earliestMemb.joinedAt);
      }
    }

    for (let i = 0; i < 12 && currentStars < 5 && windowStart; i++) {
      const windowEnd = addMonthsUtcEdge(windowStart, 6);
      if (windowEnd.getTime() > now.getTime()) break;

      const wStartIso = windowStart.toISOString();
      const wEndIso = windowEnd.toISOString();
      if (evaluatedStarts.has(wStartIso)) {
        windowStart = windowEnd;
        continue;
      }

      const { data: userSlots } = await supabase
        .from("membership_slots")
        .select("id, membership:memberships!inner(userId)")
        .eq("membership.userId", user.id);
      const slotIds = (userSlots || []).map((s: any) => s.id);
      if (slotIds.length === 0) break;

      const { count: paidCount } = await supabase
        .from("contributions")
        .select("id", { count: "exact", head: true })
        .in("membershipSlotId", slotIds)
        .eq("status", "PAID")
        .gte("dueDate", wStartIso)
        .lt("dueDate", wEndIso);

      const { count: finesCount } = await supabase
        .from("fines")
        .select("id", { count: "exact", head: true })
        .in("membershipSlotId", slotIds)
        .gte("dueDate", wStartIso)
        .lt("dueDate", wEndIso);

      evaluatedStarts.add(wStartIso);
      const paidN = paidCount || 0;
      const finesN = finesCount || 0;

      if (paidN > 0 && finesN === 0) {
        const oldStars = currentStars;
        const nextStars = Math.min(5, oldStars + 1);
        await supabase.from("users").update({ stars: nextStars }).eq("id", user.id);
        await supabase.from("audit_logs").insert({
          id: createId(),
          actorId: user.id,
          actorRole: "MEMBER",
          action: "user_star_window_evaluated",
          targetType: "User",
          targetId: user.id,
          metadata: {
            windowStart: wStartIso,
            windowEnd: wEndIso,
            awarded: true,
            paidCount: paidN,
            finesCount: 0,
            oldStars,
            newStars: nextStars,
          },
          createdAt: now.toISOString(),
        });

        const lang = user.preferredLang === "en" ? "en" : "fr";
        const firstName = (user.name || "").trim().split(/\s+/)[0] || "";
        const msg =
          lang === "en"
            ? `Bravo ${firstName}! 🎉 You have completed 6 months of tontine contributions without ever having any fines. DIVA Asso is adding +1 star (${oldStars}/5 ➜ ${nextStars}/5 ⭐). Thank you for using DIVA Asso! 🌿`
            : `Bravo ${firstName} ! 🎉 Vous avez fait 6 mois de cotisation sans jamais avoir d'amendes. Pour cela, DIVA Asso vous ajoute une étoile (${oldStars}/5 ➜ ${nextStars}/5 ⭐). Merci d'utiliser DIVA Asso ! 🌿`;

        await supabase.from("notifications").insert({
          id: createId(),
          userId: user.id,
          channel: "IN_APP",
          type: "ADMIN_BROADCAST",
          status: "SENT",
          message: msg,
          actionUrl: nextStars >= 4 ? "/loans" : "/wallet",
          createdAt: now.toISOString(),
        });
        if (user.email) {
          await supabase.from("notifications").insert({
            id: createId(),
            userId: user.id,
            channel: "EMAIL",
            type: "ADMIN_BROADCAST",
            status: "SCHEDULED",
            scheduledAt: now.toISOString(),
            message: msg,
            actionUrl: nextStars >= 4 ? "/loans" : "/wallet",
            createdAt: now.toISOString(),
          });
        }

        currentStars = nextStars;
        awardedCount++;
      } else {
        await supabase.from("audit_logs").insert({
          id: createId(),
          actorId: user.id,
          actorRole: "MEMBER",
          action: "user_star_window_evaluated",
          targetType: "User",
          targetId: user.id,
          metadata: {
            windowStart: wStartIso,
            windowEnd: wEndIso,
            awarded: false,
            paidCount: paidN,
            finesCount: finesN,
            reason: finesN > 0 ? "had_fines_in_window" : "no_paid_contributions_in_window",
          },
          createdAt: now.toISOString(),
        });
      }

      windowStart = windowEnd;
    }
  }

  return {
    task: "six-month-stars",
    ok: true,
    checkedAt: now.toISOString(),
    details: { awardedCount },
  };
}

// ---------------------------------------------------------------------------
// DISPATCHER AUTOMATIQUE (selon l'heure camerounaise actuelle)
// ---------------------------------------------------------------------------
export async function runAutoDispatcher(
  supabase: SupabaseClient,
  now = new Date(),
): Promise<TaskResult[]> {
  const parts = getCameroonDateParts(now);
  const hour = parts.hours;
  const minute = parts.minutes;
  const results: TaskResult[] = [];

  // 08h00 WAT (07:00 UTC) -> Rappel tour du lendemain & cotisations anticipées (inclut auto-wallet J-1)
  if (hour === 8 || (hour === 7 && minute >= 55)) {
    results.push(await runTurnReminderTask(supabase, now));
  } else if (hour > 8) {
    // Tout au long de la veille (J-1, >= 08h00 WAT), vérifie aussi les portefeuilles crédités en journée
    results.push(await runAutoWalletTask(supabase, now));
  }

  // 09h00 WAT (08:00 UTC) -> Relance quotidienne des retardataires bloquant la cagnotte
  if (hour === 9 || (hour === 8 && minute >= 55)) {
    results.push(await runOverdueReminderTask(supabase, now));
  }

  // 10h00 WAT (09:00 UTC) -> Rappel J-1
  if (hour === 10 || (hour === 9 && minute >= 55)) {
    results.push(await runReminderEveTask(supabase, now));
  }

  // 12h00 WAT (11:00 UTC) -> Rappel Midi
  if (hour === 12 || (hour === 11 && minute >= 55)) {
    results.push(await runReminderNoonTask(supabase, now));
  }

  // 17h00 WAT (16:00 UTC) -> Rappel Urgent
  if (hour === 17 && minute < 25) {
    results.push(await runReminderUrgentTask(supabase, now));
  }

  // 18h30 - 18h40 WAT (17:30 UTC) -> Déblocage de la cagnotte
  if (hour === 18 && minute >= 30) {
    results.push(await runFoodTurnTask(supabase, now));
  }

  // 18h31+ WAT -> Amendes de retard
  if (hour === 18 && minute >= 31) {
    results.push(await runCheckPenaltiesTask(supabase, now));
    results.push(await runLastDayFineWarningsTask(supabase, now));
    results.push(await runCycleEndFinesEnforcementTask(supabase, now));
  }

  // 08h00 WAT -> Vérification fin de cycle, étoiles 6 mois & avertissements dernier jour
  if (hour === 8 || (hour === 7 && minute >= 55)) {
    results.push(await runLastDayFineWarningsTask(supabase, now));
    results.push(await runCycleEndFinesEnforcementTask(supabase, now));
    results.push(await runSixMonthStarsTask(supabase, now));
  }

  // 07h00 WAT (06:00 UTC) -> File de remboursement
  if (hour === 7 && minute < 30) {
    results.push(await runProcessRefundQueueTask(supabase, now));
  }

  if (results.length === 0) {
    results.push({
      task: "auto-dispatcher",
      ok: true,
      checkedAt: now.toISOString(),
      details: {
        message: "No specific scheduled task due at this exact hour/minute",
        cameroonTime: `${hour.toString().padStart(2, "0")}:${minute.toString().padStart(2, "0")}`,
      },
    });
  }

  return results;
}

