/**
 * Milestone 11b — guest links (ADR-025): read-only sharing of one vehicle with anyone who has the
 * link. Pure rules (name, expiry, choices, status, summary line) plus the owner-scoped service.
 * What a guest sees is built in `guest-view.ts`.
 */
import type { ApplicationPrincipal } from "./vehicle-service";

export const GUEST_LINK_NAME_MAX = 60;

/** The only expiry choices; there are no links without an expiry. */
export const GUEST_LINK_EXPIRY_DAYS = [1, 7, 30] as const;
export type GuestLinkExpiryDays = (typeof GUEST_LINK_EXPIRY_DAYS)[number];
export const DEFAULT_GUEST_LINK_EXPIRY_DAYS: GuestLinkExpiryDays = 7;

export const GUEST_SCOPE_KEYS = [
  "vin",
  "history",
  "maintenance",
  "modifications",
  "wheelsTires",
  "factory",
  "costs",
  "documents",
  "photoPlaces"
] as const;
export type GuestScopeKey = (typeof GUEST_SCOPE_KEYS)[number];
/** What a link shows besides the car summary; albums are listed separately. */
export type GuestScope = Record<GuestScopeKey, boolean>;

/** Owner decision of 11 Dec 2026: everything a buyer needs, sensitive extras opt-in. */
export const DEFAULT_GUEST_SCOPE: Readonly<GuestScope> = {
  vin: true,
  history: true,
  maintenance: true,
  modifications: true,
  wheelsTires: true,
  factory: true,
  costs: false,
  documents: false,
  photoPlaces: false
};

const CONTROL = /\p{Cc}/u;

/** The trimmed name, or `null` when it is empty, too long or has control characters. */
export function normalizeGuestLinkName(input: string): string | null {
  const name = input.trim();
  return name.length >= 1 && name.length <= GUEST_LINK_NAME_MAX && !CONTROL.test(name)
    ? name
    : null;
}

export function guestLinkExpiry(now: Date, days: GuestLinkExpiryDays): Date {
  return new Date(now.getTime() + days * 86_400_000);
}

const SUMMARY_PARTS: ReadonlyArray<readonly [GuestScopeKey, string]> = [
  ["vin", "VIN"],
  ["history", "history"],
  ["maintenance", "maintenance"],
  ["modifications", "mods"],
  ["wheelsTires", "tires"],
  ["factory", "factory spec"]
];

/**
 * What a link includes, as one line: "VIN, history, maintenance, mods, tires, factory spec · costs
 * · 2 albums", or "Car summary only".
 */
export function guestLinkIncludes(scope: GuestScope, albumCount: number): string {
  const standard = SUMMARY_PARTS.filter(([key]) => scope[key]).map(([, label]) => label);
  const extras = [
    scope.costs ? "costs" : null,
    scope.documents ? "documents" : null,
    albumCount > 0 ? `${albumCount} ${albumCount === 1 ? "album" : "albums"}` : null,
    scope.photoPlaces && albumCount > 0 ? "photo places" : null
  ].filter((part): part is string => part !== null);
  return [standard.join(", "), ...extras].filter(Boolean).join(" · ") || "Car summary only";
}

/** `paused`: the vehicle is archived, so an otherwise active link doesn't open. */
export type GuestLinkStatus = "active" | "paused" | "expired" | "revoked";

export function guestLinkStatus(
  link: { expiresAt: Date; revokedAt: Date | null; vehicleArchived: boolean },
  now: Date
): GuestLinkStatus {
  if (link.revokedAt !== null) return "revoked";
  if (link.expiresAt.getTime() <= now.getTime()) return "expired";
  return link.vehicleArchived ? "paused" : "active";
}

/** One link as its owner sees it: never the secret or its hash. */
export type GuestLinkRecord = {
  id: string;
  vehicleId: string;
  vehicleModel: string;
  vehicleArchived: boolean;
  name: string;
  scope: GuestScope;
  albumCount: number;
  expiresAt: Date;
  revokedAt: Date | null;
  viewCount: number;
  lastViewedAt: Date | null;
  createdAt: Date;
};

export type GuestLinkListItem = GuestLinkRecord & { status: GuestLinkStatus };

/** A valid link as `resolve_guest_link` returns it to the guest page. */
export type ResolvedGuestLink = {
  id: string;
  ownerId: string;
  vehicleId: string;
  scope: GuestScope;
  expiresAt: Date;
};

export type GuestLinkErrorCode =
  /** The link, or the vehicle to share, is unknown, another owner's or (the vehicle) archived. */
  | "not_found"
  | "invalid_name"
  /** An album that isn't one of the chosen vehicle's. */
  | "invalid_album"
  /** Only an expired or revoked link can be removed from the list. */
  | "guest_link_active";

export type GuestLinkResult<T> = { ok: true; value: T } | { ok: false; error: GuestLinkErrorCode };

export type GuestLinkCreateInput = {
  name: string;
  vehicleId: string;
  expiresInDays: GuestLinkExpiryDays;
  scope: GuestScope;
  albumIds: string[];
};

export type NewGuestLink = {
  name: string;
  vehicleId: string;
  scope: GuestScope;
  albumIds: string[];
  createdAt: Date;
  expiresAt: Date;
};

export interface GuestLinkRepositoryPort {
  /** Newest first. */
  list(ownerId: string): Promise<GuestLinkRecord[]>;
  /** Stores only the secret's hash; the secret is returned this once. */
  create(
    ownerId: string,
    input: NewGuestLink
  ): Promise<GuestLinkResult<{ id: string; secret: string }>>;
  /** Revoking a revoked link changes nothing and succeeds. */
  revoke(ownerId: string, linkId: string, now: Date): Promise<GuestLinkResult<true>>;
  remove(ownerId: string, linkId: string, now: Date): Promise<GuestLinkResult<true>>;
}

export class GuestLinkService {
  constructor(
    private readonly repository: GuestLinkRepositoryPort,
    private readonly clock: () => Date = () => new Date()
  ) {}

  async list(principal: ApplicationPrincipal): Promise<GuestLinkListItem[]> {
    const now = this.clock();
    const records = await this.repository.list(principal.userId);
    return records.map((record) => ({ ...record, status: guestLinkStatus(record, now) }));
  }

  async create(
    principal: ApplicationPrincipal,
    input: GuestLinkCreateInput
  ): Promise<GuestLinkResult<{ id: string; secret: string; expiresAt: Date }>> {
    const name = normalizeGuestLinkName(input.name);
    if (name === null) return { ok: false, error: "invalid_name" };
    const createdAt = this.clock();
    const expiresAt = guestLinkExpiry(createdAt, input.expiresInDays);
    const created = await this.repository.create(principal.userId, {
      name,
      vehicleId: input.vehicleId,
      scope: input.scope,
      albumIds: [...new Set(input.albumIds)],
      createdAt,
      expiresAt
    });
    return created.ok ? { ok: true, value: { ...created.value, expiresAt } } : created;
  }

  revoke(principal: ApplicationPrincipal, linkId: string): Promise<GuestLinkResult<true>> {
    return this.repository.revoke(principal.userId, linkId, this.clock());
  }

  remove(principal: ApplicationPrincipal, linkId: string): Promise<GuestLinkResult<true>> {
    return this.repository.remove(principal.userId, linkId, this.clock());
  }
}
