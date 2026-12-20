"use server";

import { signOut } from "@/auth";

/** Signs the current user out of NextAuth and redirects to the login page. */
export async function signOutToLoginAction(): Promise<void> {
  await signOut({ redirectTo: "/login" });
}
