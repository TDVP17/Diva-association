"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { translate, type Lang } from "@/lib/i18n/translations";
import { parseJsonOrThrow, friendlyErrorMessage } from "@/lib/api-error";
import { formatMessageDate } from "@/lib/format-message-date";
import { LoadingSpinner } from "@/components/loading-spinner";
import { queueChatMessage, requestBackgroundSync } from "@/lib/offline/db";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

interface Contact {
  id: string;
  name: string;
  avatar: string | null;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  unreadCount: number;
}

interface FeedItem {
  kind: "message";
  id: string;
  senderId: string;
  content: string;
  createdAt: string;
}

function initials(name: string) {
  return name.slice(0, 2).toUpperCase();
}

/**
 * Messaging is admin-only — a member has exactly one possible contact (the
 * support admin), so there's no contact-picking UI for them at all; this
 * jumps straight into that single thread. An admin/president still sees
 * their normal list of everyone who's messaged them (their support inbox),
 * unaffected — this component is shared by both /chat (member) and
 * /admin/support (admin), differing only by the `isAdmin` prop.
 *
 * Position-exchange requests used to render inline in this thread; that
 * member-to-member feature moved to the relevant cotisation's session page
 * (see SwapRequestPanel) once peer-to-peer chat was removed, since it no
 * longer has a peer conversation to live inside of.
 */
export function ChatClient({
  currentUserId,
  isAdmin,
  lang,
}: {
  currentUserId: string;
  isAdmin: boolean;
  lang: Lang;
}) {
  const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string>) => translate(lang, key, vars);
  const searchParams = useSearchParams();
  const [contacts, setContacts] = useState<{ members: Contact[]; admin: Contact | null } | null>(null);
  const [active, setActive] = useState<Contact | null>(null);
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sendInfo, setSendInfo] = useState<string | null>(null);
  const feedEndRef = useRef<HTMLDivElement>(null);
  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = active?.id ?? null;

  // Deep link from elsewhere in the admin area (e.g. "Message" on a pending
  // membership request) — opens a conversation with that member even if
  // admin has never messaged them before, so no prior contact-list entry
  // is required. name is only a display fallback for the header; once the
  // real contacts list loads, the matching entry (with avatar/unread
  // count) takes over if present. Only applies if nothing is already
  // active, so it never overrides a conversation the user picked manually.
  //
  // For a non-admin, there's nothing to deep-link to — they only ever have
  // the one admin contact, auto-selected below regardless of `with`.
  const applyDeepLinkedContact = useCallback(
    (data: { members: Contact[]; admin: Contact | null }) => {
      if (!isAdmin) return;
      const withId = searchParams.get("with");
      if (!withId) return;
      const known = [...data.members, ...(data.admin ? [data.admin] : [])].find((c) => c.id === withId);
      setActive(
        (current) =>
          current ??
          known ?? {
            id: withId,
            name: searchParams.get("name") ?? t("chatMemberFallbackName"),
            avatar: null,
            lastMessageAt: null,
            lastMessagePreview: null,
            unreadCount: 0,
          },
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [searchParams, isAdmin],
  );

  const refreshContacts = useCallback(() => {
    fetch("/api/chat/contacts")
      .then((r) => r.json())
      .then((data) => {
        setContacts(data);
        if (!isAdmin) {
          // A member's only possible contact is Admin Support — skip the
          // list screen and open it directly.
          setActive((current) => current ?? data.admin ?? null);
        } else {
          applyDeepLinkedContact(data);
        }
      })
      .catch(() => setContacts({ members: [], admin: null }));
  }, [applyDeepLinkedContact, isAdmin]);

  useEffect(() => {
    refreshContacts();
  }, [refreshContacts]);

  const loadFeed = useCallback(async (otherId: string) => {
    try {
      const res = await fetch(`/api/chat/messages?with=${otherId}`);
      if (res.ok) setFeed((await res.json()).feed ?? []);
    } catch {
      // Background poll — a transient network hiccup here shouldn't
      // interrupt the conversation view; the next 4s tick will retry.
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    fetch(`/api/chat/messages?with=${active.id}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        setFeed(body?.feed ?? []);
        refreshContacts(); // opening a thread marks it read server-side — sync the badge
      })
      .catch(() => setFeed([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // Étape 1 (STOP CPU): remplace l'ancien polling setInterval(4000ms) par Supabase Realtime
  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        if (activeIdRef.current) void loadFeed(activeIdRef.current);
        if (isAdmin) refreshContacts();
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    if (!supabase) {
      return () => {
        document.removeEventListener("visibilitychange", handleVisibility);
      };
    }

    const channel = supabase
      .channel("chat")
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "chat_messages",
        },
        (payload) => {
          const msg = payload.new as {
            id?: string;
            senderId?: string;
            receiverId?: string;
          };
          const involvesMe =
            isAdmin ||
            msg.senderId === currentUserId ||
            msg.receiverId === currentUserId;
          if (!involvesMe) return;

          const currentActiveId = activeIdRef.current;
          if (
            currentActiveId &&
            (msg.senderId === currentActiveId || msg.receiverId === currentActiveId)
          ) {
            void loadFeed(currentActiveId);
          }
          if (isAdmin) {
            refreshContacts();
          }
        },
      )
      .subscribe();

    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      void supabase.removeChannel(channel);
    };
  }, [currentUserId, isAdmin, loadFeed, refreshContacts]);

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [feed]);

  async function queueOffline(receiverId: string, content: string) {
    await queueChatMessage({
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      receiverId,
      content,
      createdAt: new Date().toISOString(),
    });
    await requestBackgroundSync("sync-chat-messages");
    setSendInfo(t("messageQueuedOffline"));
  }

  async function sendMessage() {
    if (!active || !input.trim() || sending) return;
    setSending(true);
    setSendError(null);
    setSendInfo(null);
    const content = input.trim();
    setInput("");

    // No point attempting the fetch at all — queue it directly so it goes
    // out via Background Sync (safe to auto-send; no money involved,
    // unlike a contribution — see offline-draft-sync.tsx) the moment
    // connectivity returns.
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      await queueOffline(active.id, content);
      setSending(false);
      return;
    }

    try {
      const res = await fetch("/api/chat/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ receiverId: active.id, content }),
      });
      await parseJsonOrThrow(res, t("somethingWentWrong"));
      await loadFeed(active.id);
    } catch (err) {
      // navigator.onLine can lag reality (e.g. Wi-Fi connected but no
      // internet) — a genuine network failure (not a server rejection)
      // gets the same queue-and-retry treatment instead of just an error.
      if (err instanceof TypeError) {
        await queueOffline(active.id, content);
      } else {
        setSendError(friendlyErrorMessage(err, t("somethingWentWrong")));
        setInput(content); // don't lose what the user typed
      }
    } finally {
      setSending(false);
    }
  }

  const baseList = contacts?.members ?? [];
  const list = search.trim()
    ? baseList.filter((c) => c.name.toLowerCase().includes(search.trim().toLowerCase()))
    : baseList;

  if (active) {
    return (
      // Bottom offset accounts for the mobile BottomNav (h-20, fixed) that
      // still renders behind this view — without it the sticky input bar
      // would be hidden underneath the nav on phones. Desktop has no
      // BottomNav (md:hidden), so no offset is needed there. Uses dvh (not
      // vh) so the fixed header/input bar don't drift when a mobile
      // browser's address bar shows/hides and changes the visual viewport.
      <div className="fixed inset-x-0 top-16 bottom-20 md:bottom-0 md:left-60 z-20 flex flex-col bg-background overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-4 py-3 bg-white shadow-sm border-b border-surface-container z-10 flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            {isAdmin ? (
              <button
                className="p-2 -ml-2 text-primary hover:bg-surface-container-low rounded-full transition-colors flex items-center justify-center flex-shrink-0"
                onClick={() => setActive(null)}
                aria-label={t("backToMessages")}
              >
                <span className="material-symbols-outlined">arrow_back</span>
              </button>
            ) : (
              <Link
                href="/dashboard"
                className="p-2 -ml-2 text-primary hover:bg-surface-container-low rounded-full transition-colors flex items-center justify-center flex-shrink-0"
                aria-label={t("navHome")}
                title={t("navHome")}
              >
                <span className="material-symbols-outlined">arrow_back</span>
              </Link>
            )}
            <div className="w-10 h-10 rounded-full bg-white border border-emerald-200/60 shadow-2xs flex items-center justify-center font-title-md text-title-md overflow-hidden flex-shrink-0 p-1">
              {!isAdmin ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src="/icons/support-client.png?v=2" alt={t("customerSupport")} className="w-full h-full object-contain" />
              ) : active.avatar ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={active.avatar} alt={active.name} className="w-full h-full object-cover" />
              ) : (
                initials(active.name)
              )}
            </div>
            <h2 className="font-label-md text-label-md font-bold text-on-surface truncate">
              {!isAdmin ? t("customerSupport") : active.name}
            </h2>
          </div>

          <Link
            href="/dashboard"
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container-low hover:bg-surface-container text-primary font-label-sm text-label-sm font-medium transition-colors flex-shrink-0 shadow-sm border border-surface-variant/60"
          >
            <span className="material-symbols-outlined text-[18px]">home</span>
            <span>{t("navHome")}</span>
          </Link>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain p-4 flex flex-col gap-4 min-h-0">
          {feed.map((item) => {
            const mine = item.senderId === currentUserId;
            return (
              <div key={item.id} className={`flex flex-col max-w-[85%] ${mine ? "items-end self-end" : "items-start"}`}>
                <div
                  className={
                    mine
                      ? "bg-primary text-white shadow-sm rounded-2xl rounded-tr-sm px-4 py-3 font-body-md text-body-md"
                      : "bg-white border border-surface-container shadow-sm rounded-2xl rounded-tl-sm px-4 py-3 text-on-surface font-body-md text-body-md"
                  }
                >
                  {item.content}
                </div>
                <span className="font-label-sm text-label-sm text-outline mt-1 mx-1">
                  {formatMessageDate(new Date(item.createdAt), lang)}
                </span>
              </div>
            );
          })}
          <div ref={feedEndRef} />
        </div>

        <div className="bg-white p-3 border-t border-surface-container shadow-[0px_-4px_20px_rgba(30,41,59,0.05)] z-10 w-full flex-shrink-0">
          {sendError && <p className="font-label-sm text-label-sm text-error mb-2 px-1">{sendError}</p>}
          {sendInfo && <p className="font-label-sm text-label-sm text-on-surface-variant mb-2 px-1">{sendInfo}</p>}
          <div className="flex items-end gap-2">
            <div className="flex-1 bg-surface-container-low rounded-2xl border border-surface-container overflow-hidden focus-within:border-primary focus-within:ring-1 focus-within:ring-primary transition-all">
              <textarea
                className="w-full bg-transparent border-none py-3 px-4 font-body-md text-body-md text-on-surface focus:ring-0 resize-none max-h-24"
                placeholder={t("typeMessagePlaceholder")}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    sendMessage();
                  }
                }}
              />
            </div>
            <button
              onClick={sendMessage}
              disabled={sending || !input.trim()}
              className="w-12 h-12 rounded-full bg-primary text-white flex items-center justify-center shadow-[0px_8px_30px_rgba(30,41,59,0.12)] hover:bg-primary-container active:scale-95 transition-all flex-shrink-0 disabled:opacity-50"
            >
              <span className="material-symbols-outlined">send</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Only an admin ever reaches this list view — a member is auto-routed
  // into their single Admin Support thread above as soon as contacts load.
  return (
    <main className="px-container-padding pt-4 pb-8 max-w-2xl lg:max-w-4xl mx-auto w-full">
      <div className="sticky top-16 z-30 bg-background py-2 -mx-container-padding px-container-padding mb-4 shadow-[0px_4px_20px_rgba(30,41,59,0.05)] flex items-center justify-between gap-3">
        <h1 className="font-title-md text-title-md text-primary">
          {t("myConversations")}
        </h1>
        <Link
          href="/dashboard"
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-surface-container text-primary font-label-sm text-label-sm font-medium transition-colors flex-shrink-0 shadow-sm border border-surface-variant/60"
        >
          <span className="material-symbols-outlined text-[18px]">home</span>
          <span>{t("navHome")}</span>
        </Link>
      </div>

      <div className="relative mb-4">
        <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-outline text-[20px]">
          search
        </span>
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("searchMembersPlaceholder")}
          className="w-full bg-white border border-surface-container rounded-lg pl-10 pr-3 py-2.5 font-body-md text-body-md text-on-surface focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary"
        />
      </div>

      <div className="flex flex-col gap-2 lg:grid lg:grid-cols-2 lg:gap-3">
        {contacts === null ? (
          <LoadingSpinner className="lg:col-span-2" />
        ) : list.length === 0 ? (
          <div className="bg-white rounded-xl p-8 text-center shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border border-surface-variant lg:col-span-2 flex flex-col items-center gap-stack-gap-sm">
            <span className="material-symbols-outlined text-outline text-[40px]">forum</span>
            <p className="font-body-md text-body-md text-on-surface-variant">
              {search.trim() && baseList.length > 0 ? t("noSearchResults") : t("noConversationsYet")}
            </p>
          </div>
        ) : (
          list.map((contact) => {
            const unread = contact.unreadCount > 0;
            return (
              <button
                key={contact.id}
                onClick={() => setActive(contact)}
                className="w-full flex items-center gap-4 bg-white p-4 rounded-xl shadow-[0px_4px_20px_rgba(30,41,59,0.05)] border-b border-surface-container active:scale-[0.98] transition-transform text-left"
              >
                <div className="w-12 h-12 rounded-full bg-surface-container-high text-primary flex items-center justify-center font-title-md font-bold overflow-hidden flex-shrink-0">
                  {contact.avatar ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={contact.avatar} alt={contact.name} className="w-full h-full object-cover" />
                  ) : (
                    initials(contact.name)
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex justify-between items-baseline mb-1">
                    <h3
                      className={`font-title-md text-title-md text-on-surface truncate ${unread ? "font-bold" : "font-semibold"}`}
                    >
                      {contact.name}
                    </h3>
                    {contact.lastMessageAt && (
                      <span className="font-label-sm text-label-sm text-outline flex-shrink-0 ml-2">
                        {formatMessageDate(new Date(contact.lastMessageAt), lang)}
                      </span>
                    )}
                  </div>
                  <div className="flex justify-between items-center gap-2">
                    <p
                      className={`font-body-md text-body-md truncate ${unread ? "text-on-surface font-semibold" : "text-on-surface-variant"}`}
                    >
                      {contact.lastMessagePreview ?? t("sayHello")}
                    </p>
                    {unread && (
                      <span className="inline-flex items-center justify-center min-w-[22px] h-[22px] px-1.5 rounded-full bg-error text-on-error font-label-sm text-label-sm flex-shrink-0">
                        {contact.unreadCount}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>
    </main>
  );
}
