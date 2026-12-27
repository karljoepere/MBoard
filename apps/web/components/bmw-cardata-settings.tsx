"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  connectionCarText,
  connectionNotice,
  connectionStateText,
  connectionTitle,
  syncRequestedText
} from "@/lib/bmw-presentation";
import { bmwActionErrorText } from "@/lib/client/bmw-error";
import { formatAbsoluteTime } from "@/lib/time-format";

type Connection = {
  id: string;
  providerMode: "mock" | "personal";
  status: string;
  streamStatus: string;
  lastSuccessfulSyncAt: string | null;
  lastMeasurementAt: string | null;
  lastErrorCode: string | null;
  vehicle: { id: string; model: string; linked: boolean } | null;
  openSignIn: SignedIn | null;
};

/** Signed in at BMW; the car is still to be chosen. */
type SignedIn = { attemptId: string; vehicleId: string };

type Mapping = { vin: string; mappingType: "PRIMARY" };

type Vehicle = { id: string; model: string; vin: string | null };

type Authorization = {
  attemptId: string;
  userCode: string;
  verificationUri: string;
  pollIntervalSeconds: number;
  expiresAt: string;
};

export function BmwCarDataSettings({
  connections,
  vehicles,
  personalAllowed,
  mockAllowed
}: {
  connections: Connection[];
  vehicles: Vehicle[];
  personalAllowed: boolean;
  /**
   * M12c: the synthetic mock is offered in development and test only. In production the connect
   * button and every mock wording are hidden; an existing mock connection is still listed so it
   * can be disconnected.
   */
  mockAllowed: boolean;
}) {
  const router = useRouter();
  const [vehicleId, setVehicleId] = useState(vehicles[0]?.id ?? "");
  const [authorization, setAuthorization] = useState<Authorization | null>(null);
  // From the answer to "Check authorization", until the reloaded page data has it too.
  const [justSignedIn, setJustSignedIn] = useState<SignedIn | null>(null);
  const [linkedAttemptId, setLinkedAttemptId] = useState<string>();
  const [mappings, setMappings] = useState<Mapping[] | null>(null);
  const [selectedVin, setSelectedVin] = useState("");
  const [allowCreateContainer, setAllowCreateContainer] = useState(false);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const selectedVehicle = useMemo(
    () => vehicles.find((vehicle) => vehicle.id === vehicleId),
    [vehicleId, vehicles]
  );

  // The sign-in is stored before the cars are loaded, so this step survives a reload (M12f).
  const openSignIn = connections.find((connection) => connection.openSignIn)?.openSignIn ?? null;
  const signedIn = [justSignedIn, openSignIn].find(
    (candidate) => candidate && candidate.attemptId !== linkedAttemptId
  );
  const signedInVehicle = vehicles.find(({ id }) => id === signedIn?.vehicleId);

  async function mutate(url: string, body?: unknown) {
    setPending(true);
    setError(undefined);
    setMessage(undefined);
    try {
      const response = await fetch(url, {
        method: "POST",
        ...(body === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      });
      const payload = (await response.json()) as {
        data?: Record<string, unknown>;
        error?: { code?: string; message?: string };
      };
      // Also after a refusal: it may have changed the connection's state.
      router.refresh();
      if (!response.ok) {
        setError(bmwActionErrorText(payload.error));
        return null;
      }
      return payload.data ?? null;
    } catch {
      setError("MBoard didn't answer. Check your internet connection and try again.");
      return null;
    } finally {
      setPending(false);
    }
  }

  async function loadVehicles({ attemptId, vehicleId: intended }: SignedIn) {
    const data = await mutate(`/api/v1/bmw/authorize/${attemptId}/vehicles`);
    if (!data) return;
    const available = (data.mappings ?? []) as Mapping[];
    const vin = vehicles.find(({ id }) => id === intended)?.vin;
    setMappings(available);
    setSelectedVin((available.find((mapping) => mapping.vin === vin) ?? available[0])?.vin ?? "");
    if (available.length === 0)
      setError(
        "This BMW account has no car you are the main user of. Add the car in the My BMW app first, then load the vehicles again."
      );
    else setMessage("Confirm the car to finish.");
  }

  return (
    <Card>
      <CardHeader>
        <div>
          <h2 className="text-lg font-semibold">BMW CarData</h2>
          <p className="mt-1 text-sm text-muted">
            {mockAllowed
              ? "Manual entries keep working without a connection. Mock data is synthetic and kept apart from BMW data."
              : "Manual entries keep working without a connection."}
          </p>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        {vehicles.length === 0 ? (
          <p className="text-sm text-muted">Add a vehicle before configuring a connection.</p>
        ) : (
          <label className="block max-w-md text-sm font-medium">
            Vehicle
            <select
              className="mt-1 min-h-11 w-full rounded-xl border border-border bg-background px-3"
              value={vehicleId}
              onChange={(event) => setVehicleId(event.target.value)}
            >
              {vehicles.map((vehicle) => (
                <option key={vehicle.id} value={vehicle.id}>
                  {vehicle.model}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="flex flex-wrap gap-2 empty:hidden">
          {mockAllowed ? (
            <Button
              type="button"
              variant="outline"
              disabled={pending || !vehicleId}
              onClick={async () => {
                const data = await mutate("/api/v1/bmw/connections", { vehicleId });
                if (data)
                  setMessage(
                    "Mock connection created. Start the worker to process its synthetic snapshot."
                  );
              }}
            >
              Connect synthetic mock
            </Button>
          ) : null}
          {personalAllowed ? (
            <Button
              type="button"
              disabled={pending || !vehicleId || !selectedVehicle?.vin}
              onClick={async () => {
                const data = await mutate("/api/v1/bmw/authorize", { vehicleId });
                if (!data) return;
                setMappings(null);
                setAuthorization(data as Authorization);
              }}
            >
              Start personal authorization
            </Button>
          ) : null}
        </div>
        {!personalAllowed ? (
          <p className="text-sm text-muted">
            Connecting a BMW isn&apos;t available for this account.
          </p>
        ) : selectedVehicle?.vin ? null : (
          <p className="text-sm text-warning">
            Add this vehicle&apos;s VIN in My Garage first; BMW must confirm the same VIN.
          </p>
        )}
        {authorization ? (
          <div className="rounded-xl border border-border p-4">
            <p className="text-sm font-semibold">Authorize on BMW&apos;s site</p>
            <p className="mt-2 text-2xl font-bold tracking-wider">{authorization.userCode}</p>
            <a
              className="mt-3 inline-flex min-h-11 items-center text-sm font-semibold text-accent underline"
              href={authorization.verificationUri}
              target="_blank"
              rel="noreferrer"
            >
              Open BMW verification
            </a>
            <div className="mt-3">
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={async () => {
                  const data = await mutate(
                    `/api/v1/bmw/authorize/${authorization.attemptId}/poll`
                  );
                  if (!data) return;
                  if (data.status === "pending") {
                    const wait = `Check again in ${String(data.retryAfterSeconds)} seconds.`;
                    setMessage(
                      data.unanswered
                        ? `BMW didn't answer; your sign-in is still open. ${wait}`
                        : `BMW is still waiting for your approval. ${wait}`
                    );
                    return;
                  }
                  const next = {
                    attemptId: authorization.attemptId,
                    vehicleId: String(data.intendedVehicleId)
                  };
                  setAuthorization(null);
                  setJustSignedIn(next);
                  await loadVehicles(next);
                }}
              >
                Check authorization
              </Button>
            </div>
          </div>
        ) : null}
        {signedIn && !authorization ? (
          <div
            className="space-y-3 rounded-xl border border-border p-4"
            data-testid="bmw-choose-car"
          >
            <p className="text-sm font-semibold">
              Signed in to BMW. Choose the BMW car for {signedInVehicle?.model ?? "your vehicle"}
            </p>
            {mappings && mappings.length > 0 ? (
              <>
                <label className="block text-sm font-medium">
                  Car in your BMW account
                  <select
                    className="mt-1 min-h-11 w-full rounded-xl border border-border bg-background px-3"
                    value={selectedVin}
                    onChange={(event) => setSelectedVin(event.target.value)}
                  >
                    {mappings.map((mapping) => (
                      <option key={mapping.vin} value={mapping.vin}>
                        {mapping.vin}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex min-h-11 items-center gap-3 text-sm">
                  <input
                    type="checkbox"
                    checked={allowCreateContainer}
                    onChange={(event) => setAllowCreateContainer(event.target.checked)}
                  />
                  Create a compatible container if none can be reused
                </label>
                <Button
                  type="button"
                  disabled={pending || !selectedVin}
                  onClick={async () => {
                    const data = await mutate(`/api/v1/bmw/authorize/${signedIn.attemptId}/link`, {
                      vehicleId: signedIn.vehicleId,
                      vin: selectedVin,
                      allowCreateContainer
                    });
                    if (!data) return;
                    setMappings(null);
                    setLinkedAttemptId(signedIn.attemptId);
                    setMessage("Vehicle linked. The first data is on its way.");
                  }}
                >
                  Confirm mapping and link
                </Button>
              </>
            ) : (
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => void loadVehicles(signedIn)}
              >
                Load vehicles from BMW
              </Button>
            )}
          </div>
        ) : null}
        <div aria-live="polite">
          {message ? <p className="text-sm text-accent">{message}</p> : null}
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
        </div>
        {connections.length === 0 ? (
          <p className="text-sm text-muted">
            {mockAllowed ? "No BMW or mock connection yet." : "No BMW connection yet."}
          </p>
        ) : (
          <ul className="space-y-3">
            {connections.map((connection) => (
              <li key={connection.id} className="rounded-xl border border-border p-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="font-semibold" data-testid="bmw-connection-car">
                      {connectionTitle(connection.providerMode)} ·{" "}
                      {connectionCarText(connection.vehicle)}
                    </p>
                    <p className="mt-1 text-muted" data-testid="bmw-connection-state">
                      {connectionStateText(connection.status, connection.streamStatus)}
                    </p>
                    <p className="mt-1 text-muted">
                      Last full sync:{" "}
                      {connection.lastSuccessfulSyncAt
                        ? formatAbsoluteTime(connection.lastSuccessfulSyncAt)
                        : "Never"}{" "}
                      · latest measurement:{" "}
                      {connection.lastMeasurementAt
                        ? formatAbsoluteTime(connection.lastMeasurementAt)
                        : "Unavailable"}
                    </p>
                    <ConnectionNoticeText connection={connection} />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={
                        pending || connection.status !== "ready" || !connection.vehicle?.linked
                      }
                      onClick={async () => {
                        const data = await mutate(`/api/v1/bmw/connections/${connection.id}/sync`, {
                          vehicleId: connection.vehicle?.id
                        });
                        if (data)
                          setMessage(
                            syncRequestedText((data.delayedUntil as string | null) ?? null)
                          );
                      }}
                    >
                      Sync now
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={pending || connection.status === "disconnected"}
                      onClick={async () => {
                        if (
                          !window.confirm(
                            `Disconnect ${connection.vehicle?.model ?? "this connection"} from ${connectionTitle(connection.providerMode)}? Recorded history will remain.`
                          )
                        )
                          return;
                        const data = await mutate(
                          `/api/v1/bmw/connections/${connection.id}/disconnect`
                        );
                        if (data)
                          setMessage("Connection disconnected; recorded history was preserved.");
                      }}
                    >
                      Disconnect
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function ConnectionNoticeText({ connection }: { connection: Connection }) {
  const notice = connectionNotice(connection);
  if (!notice) return null;
  return (
    <p
      className={`mt-1 ${notice.action ? "text-warning" : "text-muted"}`}
      data-testid="bmw-connection-notice"
    >
      {notice.text}
    </p>
  );
}
