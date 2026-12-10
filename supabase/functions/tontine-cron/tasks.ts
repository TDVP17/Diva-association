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
// 1. TÂCHE : Rappel du tour de cagnotte (J-1) & Cotisation en avance (J-3, J-2, J-1)
// Horaires prévus : 07:00 UTC (08:00 WAT)
// ---------------------------------------------------------------------------
export async function runTurnReminderTask(
  supabase: SupabaseClient,
  now = new Date(),
): Promise<TaskResult> {
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const tomorrowKeyIso = toDueDateKey(tomorrow).toISOString();
  let turnBeneficiariesNotified = 0;
  let advanceRemindersSent = 0;

  const { data: activeSessions, error: sessErr } = await supabase
    .from("tontine_sessions")
    .select("id, title, type, amount, fee, startDate, status")
    .eq("status", "ACTIVE");

  if (sessErr) {
    return {
      task: "turn-reminder",
      ok: false,
      checkedAt: now.toISOString(),
      details: {},
      error: sessErr.message,
    };
  }

  for (const session of activeSessions || []) {
    const sessionTitle = session.title || session.type;

    // --- A. Bénéficiaire de la cagnotte de demain ---
    const { data: designatedSlots } = await supabase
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
          user:users!inner(id, name, email, preferredLang)
        ),
        payouts(id)
      `)
      .eq("membership.tontineSessionId", session.id)
      .not("officialPosition", "is", null)
      .not("ballDrawn", "is", null)
      .order("officialPosition", { ascending: true });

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

          // Compter le nombre de parts approuvées pour estimer le pot
          const { count: totalApprovedSlots } = await supabase
            .from("membership_slots")
            .select("id, membership:memberships!inner(tontineSessionId, status)", {
              count: "exact",
              head: true,
            })
            .eq("membership.tontineSessionId", session.id)
            .eq("membership.status", "APPROVED");

          const potEstimate =
            Number(session.amount) * (totalApprovedSlots || 1);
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
    details: { sent },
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
      .select("id, title, type")
      .eq("type", type)
      .eq("status", "ACTIVE");

    for (const session of sessions || []) {
      const { data: designatedSlots } = await supabase
        .from("membership_slots")
        .select(`
          id,
          officialPosition,
          ballDrawn,
          membership:memberships!inner(
            id,
            userId,
            tontineSessionId,
            user:users!inner(id, name, email, preferredLang)
          ),
          payouts(id)
        `)
        .eq("membership.tontineSessionId", session.id)
        .not("officialPosition", "is", null)
        .not("ballDrawn", "is", null)
        .order("officialPosition", { ascending: true });

      const winnerSlot = (designatedSlots || []).find(
        (s: any) => !s.payouts || s.payouts.length === 0,
      );

      if (!winnerSlot) continue;

      // Vérifier si toutes les parts approuvées ont payé leur cotisation pour aujourd'hui
      const { data: allSlots } = await supabase
        .from("membership_slots")
        .select("id, membership:memberships!inner(tontineSessionId, status)")
        .eq("membership.tontineSessionId", session.id)
        .eq("membership.status", "APPROVED");

      const slotIds = (allSlots || []).map((s) => s.id);
      if (slotIds.length === 0) continue;

      const { data: paidContribs } = await supabase
        .from("contributions")
        .select("id, amountPaid, feePaid")
        .in("membershipSlotId", slotIds)
        .eq("dueDate", dueDateIso)
        .eq("status", "PAID");

      const paidList = (paidContribs || []) as { id: string; amountPaid: number | string; feePaid: number | string }[];
      if (paidList.length < slotIds.length) {
        // Toutes les cotisations ne sont pas encore complétées
        continue;
      }

      // Créditer automatiquement le Portefeuille du bénéficiaire s'il ne l'a pas encore été
      const { data: existingPayout } = await supabase
        .from("payouts")
        .select("id, status, releasedAt")
        .eq("tontineSessionId", session.id)
        .eq("membershipSlotId", winnerSlot.id)
        .eq("dueDate", dueDateIso)
        .maybeSingle<{ id: string; status: string; releasedAt: string | null }>();

      const alreadyReleased = Boolean(
        existingPayout &&
          (existingPayout.status === "CONFIRMED" ||
            existingPayout.status === "RELEASED" ||
            existingPayout.releasedAt),
      );

      if (!alreadyReleased) {
        const paidAmount = paidList.reduce((sum, c) => sum + Number(c.amountPaid || 0), 0);
        const paidFees = paidList.reduce((sum, c) => sum + Number(c.feePaid || 0), 0);
        const pot = Math.round(paidAmount + 0.25 * paidFees);
        const targetPayoutId = existingPayout?.id ?? createId();
        const nowIso = new Date().toISOString();

        // Déduction éventuelle des prêts actifs/en retard
        let remainingPot = pot;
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
        let payoutClaimed = false;
        if (existingPayout) {
          const { data: updP } = await supabase
            .from("payouts")
            .update({
              payoutPhone: "DIVA_WALLET",
              payoutAccountName: winnerSlot.membership.user?.name || "Membre",
              status: "CONFIRMED",
              pot,
              deducted: totalLoanDeducted,
              netPayout: finalNetPayout,
              releasedAt: nowIso,
              memberConfirmedAt: nowIso,
              confirmedByAdmin: true,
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
            status: "CONFIRMED",
            pot,
            deducted: totalLoanDeducted,
            netPayout: finalNetPayout,
            detailsSubmittedAt: nowIso,
            releasedAt: nowIso,
            memberConfirmedAt: nowIso,
            confirmedByAdmin: true,
          });
          payoutClaimed = !insPErr;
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
              .update({ walletBalance: balAfter, updatedAt: nowIso })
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
                description: `Bouffe créditée sur compte principal (${session.title || session.type})`,
                metadata: { payoutId: targetPayoutId, pot, deducted: totalLoanDeducted },
                createdAt: nowIso,
              });
              break;
            }
          }
        }
      }

      // Enregistrement dans food_turn_logs (déduplication stricte)
      const logId = createId();
      const { error: logErr } = await supabase.from("food_turn_logs").insert({
        id: logId,
        membershipSlotId: winnerSlot.id,
        dueDate: dueDateIso,
        sentAt: new Date().toISOString(),
      });

      if (logErr) {
        // Déjà notifié
        continue;
      }

      const lang = winnerSlot.membership?.user?.preferredLang === "en" ? "en" : "fr";
      const rawName = winnerSlot.membership?.user?.name || "Gagnant";
      const firstName = rawName.trim().split(/\s+/)[0] || rawName;
      const msg = renderFoodTurnMessage(lang, firstName);

      await supabase.from("notifications").insert({
        id: createId(),
        userId: winnerSlot.membership.userId,
        tontineSessionId: session.id,
        membershipSlotId: winnerSlot.id,
        channel: "IN_APP",
        type: "FOOD_TURN",
        status: "SENT",
        message: msg,
        messageKey: "foodTurnMessage",
        messageVars: { name: firstName },
        actionUrl: `/sessions/${session.id}`,
        createdAt: new Date().toISOString(),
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
          scheduledAt: new Date().toISOString(),
          message: msg,
          actionUrl: `/sessions/${session.id}`,
          createdAt: new Date().toISOString(),
        });
      }

      notifiedCount++;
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

  // 08h00 WAT (07:00 UTC) -> Rappel tour du lendemain & cotisations anticipées
  if (hour === 8 || (hour === 7 && minute >= 55)) {
    results.push(await runTurnReminderTask(supabase, now));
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

  // 08h00 WAT -> Vérification fin de cycle & avertissements dernier jour
  if (hour === 8 || (hour === 7 && minute >= 55)) {
    results.push(await runLastDayFineWarningsTask(supabase, now));
    results.push(await runCycleEndFinesEnforcementTask(supabase, now));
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

