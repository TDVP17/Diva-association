// Supabase Edge Function: send-email
// Handles transactional and queued email notifications via Resend.

import { createClient } from "@supabase/supabase-js";

interface BrandedEmailParams {
  title: string;
  bodyHtml?: string;
  bodyText?: string;
  actionUrl?: string;
  actionLabel?: string;
  lang?: "fr" | "en";
  baseUrl?: string;
  recipientName?: string;
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

function getAppBaseUrl(): string {
  const raw = Deno.env.get("APP_URL") || "https://divaasso.com";
  return raw.replace(/^https?:\/\/www\.divaasso\.com/i, "https://divaasso.com").replace(/\/+$/, "");
}

function htmlToPlainText(html: string): string {
  return html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<a\s+(?:[^>]*?\s+)?href=(["'])(.*?)\1[^>]*>(.*?)<\/a>/gi, "$3 ($2)")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<\/div>/gi, "\n")
    .replace(/<\/tr>/gi, "\n")
    .replace(/<td[^>]*>(.*?)<\/td>/gi, "$1 ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const ASSO_TITLE_BADGE = "Coucou mon Asso 🌿";

function enrichWithEmailEmojis(text: string): string {
  if (!text) return "";
  let enriched = text;

  const replacements: Array<[RegExp, string]> = [
    [/\b(cotisation|cotisations)\b(?!\s*[\p{Extended_Pictographic}])/giu, "$1 💳"],
    [/\b(portefeuille|wallet)\b(?!\s*[\p{Extended_Pictographic}])/giu, "$1 💼"],
    [/\b(amende|amendes)\b(?!\s*[\p{Extended_Pictographic}])/giu, "$1 ⚠️"],
    [/\b(prêt|prêts|loan|loans)\b(?!\s*[\p{Extended_Pictographic}])/giu, "$1 🤝"],
    [/\b(retrait|retraits|withdrawal)\b(?!\s*[\p{Extended_Pictographic}])/giu, "$1 💸"],
    [/\b(tontine|tontines)\b(?!\s*[\p{Extended_Pictographic}])/giu, "$1 👥"],
    [/\b(cagnotte|cagnottes)\b(?!\s*[\p{Extended_Pictographic}])/giu, "$1 💰"],
    [/\b(Orange Money)\b(?!\s*[\p{Extended_Pictographic}])/giu, "$1 🟠"],
    [/\b(MTN|Mobile Money|MoMo)\b(?!\s*[\p{Extended_Pictographic}])/giu, "$1 🟡"],
    [/\b(validé|validée|approuvé|approuvée|succès|success)\b(?!\s*[\p{Extended_Pictographic}])/giu, "$1 ✅"],
    [/\b(archivée\/supprimée|archivée|supprimée)\b(?!\s*[\p{Extended_Pictographic}])/giu, "$1 📁"],
    [/\b(sécurité|code secret|code pin)\b(?!\s*[\p{Extended_Pictographic}])/giu, "$1 🔒"],
    [/\b(rappel|urgent)\b(?!\s*[\p{Extended_Pictographic}])/giu, "$1 ⏰"],
    [/\b(bienvenue|welcome|félicitations)\b(?!\s*[\p{Extended_Pictographic}])/giu, "$1 🎉"],
    [/\b(merci)\b(?!\s*[\p{Extended_Pictographic}])/giu, "$1 🙏"],
  ];

  for (const [pattern, replacement] of replacements) {
    enriched = enriched.replace(pattern, replacement);
  }

  enriched = enriched.replace(/([\p{Extended_Pictographic}])\s*\1+/gu, "$1");

  return enriched;
}

const LEADING_GREETING_PREFIX_RE =
  /^(?:salut|bonjour|bonsoir|coucou|hello|hi|hey)(?:\s*,?\s+[^\r\n!?:—]{1,40}?)?(?:\s*👋)?\s*(?:[!?:—-]+)\s*/iu;

const OPENING_GREETING_RE =
  /^\s*(?:[\p{Extended_Pictographic}\uFE0F\u200D\u20E3\s]*)(?:salut|bonjour|bonsoir|coucou|hello|hi\b|hey\b|dear\b|cher|chère|félicitations|congratulations)\b/iu;

const STANDALONE_GREETING_LINE_RE =
  /^\s*((?:salut|bonjour|bonsoir|coucou|hello|hi|hey)(?:\s*,?\s+[^\r\n!?:—]{1,40}?)?(?:\s*👋)?\s*[!.]?)\s*\r?\n\s*\r?\n\s*([\s\S]+)$/iu;

function stripLeadingGreetingPrefix(text: string): string {
  return text.trim().replace(LEADING_GREETING_PREFIX_RE, "").trim();
}

function formatBroadcastTitle(rawTitle: string): string {
  const cleaned = stripLeadingGreetingPrefix(rawTitle);
  if (!cleaned) return ASSO_TITLE_BADGE;
  if (/^(?:[\p{Extended_Pictographic}\uFE0F\u200D\s]*(?:DIVA\s+)?Asso\.?\b)/iu.test(cleaned)) {
    return cleaned.replace(/^(?:[\p{Extended_Pictographic}\uFE0F\u200D\s]*(?:DIVA\s+)?Asso\.?\s*)/iu, "Coucou mon Asso 🌿 ");
  }
  return `${ASSO_TITLE_BADGE} — ${cleaned}`;
}

function hasOpeningGreeting(text: string): boolean {
  const headLines = text.trim().split(/\r?\n/).slice(0, 3);
  return headLines.some((line) => OPENING_GREETING_RE.test(line));
}

function renderBrandedEmailHtml(params: BrandedEmailParams): string {
  const baseUrl = params.baseUrl || getAppBaseUrl();
  const logoUrl = `${baseUrl}/new-logo.png?v=2`;
  const primaryColor = "#003528";
  const rawUrl = params.actionUrl?.trim() || "/dashboard";
  let targetUrl = "";

  if (rawUrl.startsWith("http")) {
    try {
      const parsed = new URL(rawUrl);
      const baseOrigin = new URL(baseUrl).origin;
      if (parsed.origin === baseOrigin) {
        targetUrl = `${baseUrl}/open?target=${encodeURIComponent(parsed.pathname + parsed.search)}`;
      } else {
        targetUrl = rawUrl;
      }
    } catch {
      targetUrl = rawUrl;
    }
  } else {
    const cleanPath = rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`;
    targetUrl = `${baseUrl}/open?target=${encodeURIComponent(cleanPath)}`;
  }

  const actionButton = `
    <div style="margin: 28px 0 10px 0; text-align: center;">
      <a href="${targetUrl}" 
         style="background: linear-gradient(135deg, #025b34 0%, #003528 100%); color: #ffffff; border: 1.5px solid #efc25b; padding: 13px 30px; text-decoration: none; border-radius: 10px; font-weight: 700; font-size: 15px; display: inline-block; box-shadow: 0 4px 14px rgba(2,91,52,0.3); letter-spacing: 0.3px;">
        ${params.actionLabel || (params.lang === "en" ? "Open in App" : "Ouvrir dans l'application")}
      </a>
    </div>
  `;

  const rawRecipient = params.recipientName?.trim();
  const firstName = rawRecipient ? rawRecipient.split(/\s+/)[0] : "";
  const greetingHtml = firstName
    ? `<p style="font-size: 16px; font-weight: 700; color: #003528; margin: 0 0 14px 0;">${
        params.lang === "en" ? `Hello, ${firstName} 👋` : `Salut, ${firstName} 👋`
      }</p>`
    : "";

  const sanitizeEmailBody = (str: string) => {
    return str
      .replace(/\b(?:Bonjour|Bonsoir)\b/gi, "Salut")
      .replace(/Salut,\s*\{name\}\s*👋/g, firstName ? `Salut, ${firstName} 👋` : "Salut 👋")
      .replace(/Hello,\s*\{name\}\s*👋/g, firstName ? `Hello, ${firstName} 👋` : "Hello 👋")
      .replace(/Bonjour,\s*\{name\}\s*👋/g, firstName ? `Salut, ${firstName} 👋` : "Salut 👋")
      .replace(/Bonsoir,\s*\{name\}\s*👋/g, firstName ? `Salut, ${firstName} 👋` : "Salut 👋")
      .replace(/,\s*\{name\}/g, firstName ? `, ${firstName}` : "")
      .replace(/\{name\}/g, firstName || "");
  };

  const rawTitle = (params.title || "").trim();
  let cleanTitle = LEADING_GREETING_PREFIX_RE.test(rawTitle)
    ? formatBroadcastTitle(rawTitle)
    : rawTitle || ASSO_TITLE_BADGE;

  const genericTitles = [
    "diva asso",
    "diva asso.",
    "mon asso",
    "mon asso 🌿",
    "coucou mon asso",
    "coucou mon asso 🌿",
    "annonce",
    "announcement",
    "notification",
  ];

  if (
    !cleanTitle ||
    genericTitles.includes(cleanTitle.toLowerCase().trim()) ||
    /^(?:[\p{Extended_Pictographic}\uFE0F\u200D\s]*(?:DIVA\s+)?Asso\.?\s*)$/iu.test(cleanTitle)
  ) {
    cleanTitle = ASSO_TITLE_BADGE;
  }

  let content = "";
  if (params.bodyHtml) {
    const cleanHtml = enrichWithEmailEmojis(sanitizeEmailBody(params.bodyHtml));
    const htmlHeadText = cleanHtml
      .replace(/<[^>]+>/g, "\n")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 3)
      .join("\n");
    content = hasOpeningGreeting(htmlHeadText) ? cleanHtml : `${greetingHtml}${cleanHtml}`;
  } else {
    const rawText = params.bodyText || "";
    const cleanText = enrichWithEmailEmojis(sanitizeEmailBody(rawText).trim());
    const standaloneGreetingMatch = cleanText.match(STANDALONE_GREETING_LINE_RE);

    if (standaloneGreetingMatch) {
      const existingGreeting = standaloneGreetingMatch[1].trim();
      const restBody = standaloneGreetingMatch[2].trim();
      content = `<p style="font-size: 16px; font-weight: 700; color: #003528; margin: 0 0 14px 0;">${existingGreeting}</p><p style="font-size: 15px; line-height: 1.65; color: #334155; margin: 0; white-space: pre-line;">${restBody}</p>`;
    } else if (hasOpeningGreeting(cleanText)) {
      content = `<p style="font-size: 15px; line-height: 1.65; color: #334155; margin: 0; white-space: pre-line;">${cleanText}</p>`;
    } else {
      content = `${greetingHtml}<p style="font-size: 15px; line-height: 1.65; color: #334155; margin: 0; white-space: pre-line;">${cleanText}</p>`;
    }
  }

  return `
    <!DOCTYPE html>
    <html lang="${params.lang || "fr"}">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>${cleanTitle}</title>
    </head>
    <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f1f5f3; margin: 0; padding: 24px 12px; -webkit-font-smoothing: antialiased;">
      <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 580px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; border: 1px solid #d1fae5; overflow: hidden; box-shadow: 0 8px 24px rgba(0, 53, 40, 0.08);">
        <!-- Accent bar -->
        <tr>
          <td style="height: 5px; background: linear-gradient(90deg, #efc25b 0%, #fed65b 50%, #efc25b 100%);"></td>
        </tr>
        <!-- En-tête avec Logo Officiel DIVA Asso et Badge Coucou mon Asso -->
        <tr>
          <td style="padding: 26px 24px 22px; text-align: center; background: linear-gradient(180deg, #003528 0%, #025b34 100%);">
            <a href="${baseUrl}" target="_blank" style="text-decoration: none; display: inline-block;">
              <img src="${logoUrl}" alt="DIVA Asso" width="68" height="68" style="display: block; margin: 0 auto; border: 0; outline: none; background: transparent; object-fit: contain;" />
            </a>
            <div style="display: inline-block; margin-top: 12px; background-color: rgba(239, 194, 91, 0.2); border: 1px solid #efc25b; color: #efc25b; padding: 4px 16px; border-radius: 20px; font-size: 13px; font-weight: 800; letter-spacing: 0.3px;">
              Coucou mon Asso 🌿
            </div>
          </td>
        </tr>
        <!-- Contenu -->
        <tr>
          <td style="padding: 30px 28px 22px;">
            <h2 style="color: #003528; font-size: 18px; font-weight: 800; margin-top: 0; margin-bottom: 18px; line-height: 1.4; border-left: 4px solid #efc25b; padding-left: 12px;">${cleanTitle}</h2>
            <div style="font-size: 15px; line-height: 1.65; color: #334155;">
              ${content}
            </div>
            ${actionButton}
          </td>
        </tr>
        <!-- Pied de page -->
        <tr>
          <td style="padding: 22px 24px 26px; background: linear-gradient(180deg, #025b34 0%, #003528 100%); border-top: 2px solid #efc25b; text-align: center; color: #d1fae5;">
            <p style="font-size: 12px; color: #ffffff; margin: 0 0 6px 0; font-weight: 600;">
              <strong>DIVA Asso.</strong> — ${
                params.lang === "en"
                  ? "Secure management of tontines, contributions, and guaranteed loans"
                  : "Plateforme sécurisée de gestion des tontines, cotisations et prêts"
              }
            </p>
            <p style="font-size: 11px; color: #efc25b; margin: 0; font-weight: 600;">
              © ${new Date().getFullYear()} <a href="https://divaasso.com" style="color: #efc25b; text-decoration: underline;">divaasso.com</a> • Cameroun
            </p>
          </td>
        </tr>
      </table>
    </body>
    </html>
  `.trim();
}

async function sendViaResend(options: {
  to: string | string[];
  subject: string;
  html: string;
  from?: string;
}): Promise<{ ok: boolean; id?: string; error?: string }> {
  const apiKey = (Deno.env.get("RESEND_API_KEY") ?? "").trim().replace(/^["']|["']$/g, "");
  if (!apiKey) {
    return { ok: false, error: "RESEND_API_KEY is not configured" };
  }

  const from =
    options.from ||
    Deno.env.get("RESEND_FROM") ||
    Deno.env.get("EMAIL_FROM") ||
    "DIVA Asso <contact@divaasso.com>";

  const replyTo = Deno.env.get("RESEND_REPLY_TO") || "contact@divaasso.com";
  const plainText = htmlToPlainText(options.html);

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      reply_to: replyTo,
      to: options.to,
      subject: options.subject,
      html: options.html,
      text: plainText,
      headers: {
        "X-Entity-Ref-ID": crypto.randomUUID(),
      },
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    return {
      ok: false,
      error: errBody?.message || `Resend error HTTP ${res.status}`,
    };
  }

  const data = await res.json().catch(() => ({}));
  return { ok: true, id: data.id };
}

async function verifyAuth(req: Request, supabaseAdmin: ReturnType<typeof createClient>) {
  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();

  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const cronSecret = Deno.env.get("CRON_SECRET") || "";

  if (token && (token === serviceRoleKey || token === cronSecret)) {
    return { authorized: true, role: "admin", isInternal: true };
  }

  if (!token) {
    return { authorized: false, error: "Missing authorization token" };
  }

  const { data: { user }, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !user) {
    return { authorized: false, error: "Invalid user session token" };
  }

  return { authorized: true, role: "user", user };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: CORS_HEADERS });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
    auth: { persistSession: false },
  });

  const auth = await verifyAuth(req, supabaseAdmin);
  if (!auth.authorized) {
    return new Response(JSON.stringify({ error: auth.error || "Unauthorized" }), {
      status: 401,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
    });
  }

  const url = new URL(req.url);
  const actionParam = url.searchParams.get("action");

  let body: Record<string, any> = {};
  if (req.method === "POST") {
    body = await req.json().catch(() => ({}));
  }

  const action = body.action || actionParam || "send";

  // ACTION 1: Process notification queue
  if (action === "process-queue") {
    const { data: dueNotifications, error: fetchErr } = await supabaseAdmin
      .from("notifications")
      .select("id, userId, channel, type, message, actionUrl, retryCount, user:users!inner(id, email, name, preferredLang)")
      .in("status", ["PENDING", "SCHEDULED"])
      .eq("channel", "EMAIL")
      .lte("scheduledAt", new Date().toISOString())
      .order("scheduledAt", { ascending: true })
      .limit(25);

    if (fetchErr) {
      return new Response(JSON.stringify({ ok: false, error: fetchErr.message }), {
        status: 500,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }

    let sent = 0;
    let failed = 0;

    for (const notif of (dueNotifications || [])) {
      await supabaseAdmin.from("notifications").update({ status: "PROCESSING" }).eq("id", notif.id);

      // Guard: PAYMENT_SUCCESS emails are already sent as official PDF receipts via settleContribution.
      // Skip queue re-delivery to prevent duplicates.
      if (notif.type === "PAYMENT_SUCCESS") {
        await supabaseAdmin.from("notifications").update({
          status: "SENT",
          sentAt: new Date().toISOString(),
        }).eq("id", notif.id);
        continue;
      }

      // Guard: Strict daily rate limit of 2 emails per 24 hours for failures and reminders
      const rateLimitedTypes = ["PAYMENT_FAILED", "CONTRIBUTION_REMINDER", "FINE_REMINDER"];
      if (rateLimitedTypes.includes(notif.type)) {
        const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const { count: dailySentCount } = await supabaseAdmin
          .from("notifications")
          .select("id", { count: "exact", head: true })
          .eq("userId", notif.userId)
          .eq("channel", "EMAIL")
          .eq("type", notif.type)
          .eq("status", "SENT")
          .gte("createdAt", oneDayAgo);

        if ((dailySentCount || 0) >= 2) {
          await supabaseAdmin.from("notifications").update({
            status: "FAILED",
            errorMessage: "Daily email limit of 2 reached for this notification type",
          }).eq("id", notif.id);
          continue;
        }
      }

      const user = notif.user;
      if (!user?.email) {
        await supabaseAdmin.from("notifications").update({
          status: "FAILED",
          errorMessage: "Recipient has no email on file",
        }).eq("id", notif.id);
        failed++;
        continue;
      }

      const lang = user.preferredLang === "en" ? "en" : "fr";
      let subject = ASSO_TITLE_BADGE;
      let bodyText = notif.message || "";

      if (notif.type === "ADMIN_BROADCAST") {
        if (bodyText.includes("\n\n")) {
          const parts = bodyText.split("\n\n");
          subject = formatBroadcastTitle(parts[0]);
          bodyText = parts.slice(1).join("\n\n").trim();
        } else {
          subject = ASSO_TITLE_BADGE;
        }
      }

      const emailHtml = renderBrandedEmailHtml({
        title: subject,
        bodyText,
        actionUrl: notif.actionUrl || "/dashboard",
        lang,
        recipientName: user.name || undefined,
      });

      const sendResult = await sendViaResend({
        to: user.email,
        subject,
        html: emailHtml,
      });

      if (sendResult.ok) {
        await supabaseAdmin.from("notifications").update({
          status: "SENT",
          sentAt: new Date().toISOString(),
        }).eq("id", notif.id);
        sent++;
      } else {
        const retryCount = (notif.retryCount || 0) + 1;
        await supabaseAdmin.from("notifications").update({
          status: retryCount >= 3 ? "FAILED" : "SCHEDULED",
          retryCount: retryCount,
          errorMessage: sendResult.error,
          scheduledAt: new Date(Date.now() + 2 * 60 * 1000).toISOString(),
        }).eq("id", notif.id);
        failed++;
      }
    }

    return new Response(
      JSON.stringify({ ok: true, processed: (dueNotifications || []).length, sent, failed }),
      { headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
    );
  }

  // ACTION 2: Direct transactional send
  const to = body.to;
  const subject = body.subject;
  let html = body.html;

  if (!to || !subject) {
    return new Response(JSON.stringify({ error: "Missing required fields: to, subject" }), {
      status: 400,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
    });
  }

  if (!html) {
    html = renderBrandedEmailHtml({
      title: body.title || subject,
      bodyText: body.bodyText,
      bodyHtml: body.bodyHtml,
      actionUrl: body.actionUrl,
      actionLabel: body.actionLabel,
      lang: body.lang || "fr",
      recipientName: body.recipientName,
    });
  }

  const result = await sendViaResend({
    to,
    subject,
    html,
    from: body.from,
  });

  return new Response(JSON.stringify(result), {
    status: result.ok ? 200 : 500,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
});
