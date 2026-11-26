import "server-only";

import { IdentityRepository } from "@mboard/db";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { auth } from "../auth";
import { database } from "./database";

const identities = new IdentityRepository(database.db);

export async function currentPrincipal() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return null;
  return identities.getPrincipal(session.user.id);
}

export async function requirePrincipal() {
  const principal = await currentPrincipal();
  if (!principal) redirect("/login");
  return principal;
}

export async function requireAdministrator() {
  const principal = await currentPrincipal();
  if (!principal || principal.role !== "administrator") return null;
  return principal;
}
