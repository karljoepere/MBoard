"use client";

import {
  CUSTOM_FACTS_MAX,
  CUSTOM_FACT_LABEL_MAX_LENGTH,
  FACTORY_FACT_DEFINITIONS,
  FACTORY_FACT_GROUPS,
  FACTORY_FACT_GROUP_LABELS,
  FACTORY_SOURCE_NAMES,
  FACT_CODE_MAX_LENGTH,
  FACT_VALUE_MAX_LENGTH,
  MANUAL_FACTORY_SOURCES,
  type FactorySource,
  type ImportPlan
} from "@mboard/domain";
import { Plus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import {
  ConfirmDialog,
  MutationStatus,
  type MutationState
} from "@/components/maintenance/form-dialog";
import { Launcher } from "@/components/maintenance/launchers";
import { Button } from "@/components/ui/button";
import {
  factEditsBody,
  factsDraft,
  newCustomDraftKey,
  sendArchive,
  sourceAfterEdit,
  type FactSnapshot,
  type FactsDraft
} from "@/lib/client/factory-forms";
import { sendJson, vehicleApiPath } from "@/lib/client/maintenance-forms";
import {
  IMPORT_IMAGE_TEXT,
  importAppliedMessage,
  optionChangeLines,
  plannedValueText
} from "@/lib/factory-presentation";

const hintClassName = "mt-1 block text-xs font-normal text-muted";

// ---------------------------------------------------------------------------------------------
// Import

function ImportPreview({ plan, vin }: { plan: ImportPlan; vin: string }) {
  const updates = plan.facts.filter((change) => change.kind !== "kept");
  const kept = plan.facts.filter((change) => change.kind === "kept");
  return (
    <div className="space-y-4 text-sm" data-testid="import-preview">
      <p className="break-words">
        <span className="font-medium text-accent">VIN matches this car</span>{" "}
        <span className="font-mono text-xs text-muted">{vin}</span>
      </p>
      <section aria-labelledby="import-facts-heading">
        <h3 id="import-facts-heading" className="font-semibold">
          Facts
        </h3>
        {updates.length === 0 ? (
          <p className="text-muted">No facts to set or change.</p>
        ) : (
          <ul className="mt-1 space-y-1" data-testid="import-fact-changes">
            {updates.map((change) => (
              <li key={change.key} className="break-words">
                <span className="text-muted">{change.label}: </span>
                {change.kind === "changed" ? (
                  <>
                    {plannedValueText(change.before)} → {plannedValueText(change.after)}
                  </>
                ) : (
                  plannedValueText(change.after)
                )}
              </li>
            ))}
          </ul>
        )}
        {plan.unchangedFacts > 0 ? (
          <p className="mt-1 text-muted">
            {plan.unchangedFacts} {plan.unchangedFacts === 1 ? "fact is" : "facts are"} already up
            to date.
          </p>
        ) : null}
        {plan.skippedValues > 0 ? (
          <p className="mt-1 text-muted">
            {plan.skippedValues} archive {plan.skippedValues === 1 ? "value" : "values"} could not
            be used and {plan.skippedValues === 1 ? "is" : "are"} skipped.
          </p>
        ) : null}
      </section>
      {kept.length > 0 ? (
        <section aria-labelledby="import-kept-heading">
          <h3 id="import-kept-heading" className="font-semibold">
            Kept (your entry)
          </h3>
          <ul className="mt-1 space-y-1" data-testid="import-kept">
            {kept.map((change) =>
              change.kind === "kept" ? (
                <li key={change.key} className="break-words">
                  <span className="text-muted">{change.label}: </span>
                  {plannedValueText(change.current)}{" "}
                  <span className="text-muted">(archive: {plannedValueText(change.archive)})</span>
                </li>
              ) : null
            )}
          </ul>
        </section>
      ) : null}
      <section aria-labelledby="import-options-heading">
        <h3 id="import-options-heading" className="font-semibold">
          Option codes
        </h3>
        <ul className="mt-1 space-y-1 break-words" data-testid="import-options">
          {optionChangeLines(plan).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="import-image-heading">
        <h3 id="import-image-heading" className="font-semibold">
          Image
        </h3>
        <p data-testid="import-image">{IMPORT_IMAGE_TEXT[plan.image]}</p>
      </section>
    </div>
  );
}

function ImportArchiveForm({
  vehicleId,
  vin,
  onSaved,
  onCancel
}: {
  vehicleId: string;
  vin: string | null;
  onSaved: (message: string) => void;
  onCancel: () => void;
}) {
  const inputId = useId();
  const statusId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const pending = state.kind === "pending";

  if (!vin)
    return (
      <div className="mt-5 space-y-4 text-sm">
        <p role="alert" className="text-danger">
          Add the VIN in My Garage first.
        </p>
        <p className="text-muted">
          The archive is checked against this car&apos;s VIN before anything is imported.
        </p>
        <Button type="button" variant="outline" onClick={onCancel}>
          Close
        </Button>
      </div>
    );

  return (
    <div className="mt-5 space-y-4">
      <label className="block text-sm font-medium" htmlFor={inputId}>
        BMW CarData archive (XML)
        <span className={hintClassName}>
          The archive from the MyBMW web portal → BMW CarData, at most 5 MB (Settings › Help
          explains where to find it). Only the basic vehicle data and the image are read; the file
          itself is not kept.
        </span>
      </label>
      <input
        id={inputId}
        type="file"
        accept=".xml,application/xml,text/xml"
        aria-describedby={statusId}
        disabled={pending}
        className="block w-full max-w-full text-sm file:mr-3 file:min-h-11 file:rounded-xl file:border file:border-border file:bg-background file:px-3 file:text-sm file:font-medium file:text-foreground"
        onChange={async (event) => {
          const chosen = event.target.files?.[0] ?? null;
          setFile(chosen);
          setPlan(null);
          if (!chosen) {
            setState({ kind: "idle" });
            return;
          }
          setState({ kind: "pending" });
          const result = await sendArchive(vehicleId, chosen, "preview");
          if (!result.ok) {
            setState({ kind: "error", message: result.message });
            return;
          }
          setPlan(result.data.plan);
          setState({ kind: "idle" });
        }}
      />
      {pending && !plan ? (
        <p className="text-sm text-muted" aria-live="polite">
          Reading the archive…
        </p>
      ) : null}
      {plan ? <ImportPreview plan={plan} vin={vin} /> : null}
      <MutationStatus id={statusId} state={state} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={!plan || !file || pending}
          aria-busy={pending}
          onClick={async () => {
            if (!file || !plan) return;
            setState({ kind: "pending" });
            const result = await sendArchive(vehicleId, file, "apply");
            if (!result.ok) {
              setState({ kind: "error", message: result.message });
              return;
            }
            onSaved(importAppliedMessage(result.data.plan));
          }}
        >
          {pending && plan ? "Applying…" : "Apply import"}
        </Button>
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function ImportArchiveLauncher({
  vehicleId,
  vin,
  className
}: {
  vehicleId: string;
  vin: string | null;
  className?: string;
}) {
  return (
    <Launcher
      label="Import BMW archive (XML)"
      {...(className ? { className } : {})}
      title="Import BMW archive (XML)"
      description="Choose the archive to see what will change. Nothing is saved until you apply it."
    >
      {(onSaved, close) => (
        <ImportArchiveForm vehicleId={vehicleId} vin={vin} onSaved={onSaved} onCancel={close} />
      )}
    </Launcher>
  );
}

// ---------------------------------------------------------------------------------------------
// Edit

function SourceSelect({
  value,
  onChange,
  label
}: {
  value: FactorySource;
  onChange: (source: FactorySource) => void;
  label: string;
}) {
  return (
    <label className="block min-w-0 text-xs font-medium text-muted">
      Source
      <select
        className={fieldClassName}
        aria-label={`Source of ${label}`}
        value={value}
        onChange={(event) => onChange(event.target.value as FactorySource)}
      >
        {value === "cardata_archive" ? (
          <option value="cardata_archive">{FACTORY_SOURCE_NAMES.cardata_archive}</option>
        ) : null}
        {MANUAL_FACTORY_SOURCES.map((source) => (
          <option key={source} value={source}>
            {FACTORY_SOURCE_NAMES[source]}
          </option>
        ))}
      </select>
    </label>
  );
}

const KIND_HINTS = {
  date: "A full date.",
  positive_integer: "A whole number.",
  text: null
} as const;

function RemoveImageButton({ vehicleId, linkCount }: { vehicleId: string; linkCount: number }) {
  const router = useRouter();
  const lastLink = linkCount <= 1;
  return (
    <ConfirmDialog
      triggerLabel="Remove image"
      title="Remove the BMW image?"
      description={
        lastLink ? (
          <p>The image file is deleted. A later import of the archive adds it again.</p>
        ) : (
          <p>
            The image is removed from the factory specification. The file stays attached to{" "}
            {linkCount - 1} other {linkCount - 1 === 1 ? "record" : "records"}.
          </p>
        )
      }
      confirmLabel={lastLink ? "Remove and delete file" : "Remove image"}
      onConfirm={async () => {
        const query = lastLink ? "?confirmFileDeletion=true" : "";
        const result = await sendJson(
          `${vehicleApiPath(vehicleId, "factory-specification", "image")}${query}`,
          "DELETE"
        );
        if (!result.ok) return { ok: false, message: result.message };
        router.refresh();
        return { ok: true };
      }}
    />
  );
}

function EditFactsForm({
  vehicleId,
  vin,
  facts,
  image,
  onSaved,
  onCancel
}: {
  vehicleId: string;
  vin: string | null;
  facts: FactSnapshot[];
  image: { linkCount: number } | null;
  onSaved: (message: string) => void;
  onCancel: () => void;
}) {
  const statusId = useId();
  const [draft, setDraft] = useState<FactsDraft>(() => factsDraft(facts));
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const pending = state.kind === "pending";

  const updateStandard = (index: number, change: Partial<FactsDraft["standard"][number]>) =>
    setDraft((current) => ({
      ...current,
      standard: current.standard.map((fact, position) =>
        position === index ? { ...fact, ...change } : fact
      )
    }));
  const updateCustom = (index: number, change: Partial<FactsDraft["custom"][number]>) =>
    setDraft((current) => ({
      ...current,
      custom: current.custom.map((field, position) =>
        position === index ? { ...field, ...change } : field
      )
    }));

  return (
    <form
      className="mt-5 space-y-5 max-md:pb-20"
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        const body = factEditsBody(facts, draft);
        if (!body.ok) {
          setState({ kind: "error", message: body.message });
          return;
        }
        if (body.value.length === 0) {
          onSaved("Nothing to save.");
          return;
        }
        setState({ kind: "pending" });
        const result = await sendJson(
          vehicleApiPath(vehicleId, "factory-specification", "facts"),
          "PATCH",
          { facts: body.value }
        );
        if (!result.ok) {
          setState({ kind: "error", message: result.message });
          return;
        }
        onSaved("Factory specification saved.");
      }}
    >
      <p className="text-sm text-muted">
        Leave a field empty when it is not known; clearing a value removes it. A value from the
        CarData archive that you change becomes your entry and is not overwritten by later imports.
      </p>
      {FACTORY_FACT_GROUPS.filter((group) => group !== "other").map((group) => (
        <fieldset
          key={group}
          className="min-w-0 space-y-3 rounded-xl border border-border p-3"
          data-testid={`edit-group-${group}`}
        >
          <legend className="px-1 text-sm font-semibold">{FACTORY_FACT_GROUP_LABELS[group]}</legend>
          {group === "identification" ? (
            <p className="text-sm">
              <span className="text-muted">VIN </span>
              <span className="break-all font-mono">{vin ?? "Not recorded"}</span>
              <span className={hintClassName}>Edit the VIN in My Garage.</span>
            </p>
          ) : null}
          {FACTORY_FACT_DEFINITIONS.filter((definition) => definition.group === group).map(
            (definition) => {
              const index = draft.standard.findIndex((fact) => fact.key === definition.key);
              const fact = draft.standard[index];
              if (!fact) return null;
              const hint = KIND_HINTS[definition.kind];
              return (
                <div
                  key={definition.key}
                  className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_11rem]"
                  data-testid={`edit-fact-${definition.key}`}
                >
                  <div
                    className={
                      definition.hasCode
                        ? "grid min-w-0 gap-2 min-[400px]:grid-cols-[minmax(0,1fr)_6rem]"
                        : "min-w-0"
                    }
                  >
                    <label className="block min-w-0 text-sm font-medium">
                      {definition.label}
                      {definition.key === "power_kw" ? " (kW)" : ""}
                      {hint ? <span className={hintClassName}>{hint}</span> : null}
                      <input
                        className={fieldClassName}
                        type={definition.kind === "date" ? "date" : "text"}
                        inputMode={definition.kind === "positive_integer" ? "numeric" : undefined}
                        maxLength={FACT_VALUE_MAX_LENGTH}
                        value={fact.value}
                        onChange={(event) =>
                          updateStandard(index, {
                            value: event.target.value,
                            source: sourceAfterEdit(fact.source)
                          })
                        }
                      />
                    </label>
                    {definition.hasCode ? (
                      <label className="block min-w-0 text-sm font-medium">
                        Code
                        <input
                          className={`${fieldClassName} font-mono`}
                          aria-label={`${definition.label} code`}
                          maxLength={FACT_CODE_MAX_LENGTH}
                          value={fact.code}
                          onChange={(event) =>
                            updateStandard(index, {
                              code: event.target.value,
                              source: sourceAfterEdit(fact.source)
                            })
                          }
                        />
                      </label>
                    ) : null}
                  </div>
                  <SourceSelect
                    label={definition.label}
                    value={fact.source}
                    onChange={(source) => updateStandard(index, { source })}
                  />
                </div>
              );
            }
          )}
        </fieldset>
      ))}

      <fieldset
        className="min-w-0 space-y-3 rounded-xl border border-border p-3"
        data-testid="edit-custom"
      >
        <legend className="px-1 text-sm font-semibold">Other</legend>
        <p className="text-xs text-muted">
          Your own fields, up to {CUSTOM_FACTS_MAX}, each with a label of up to{" "}
          {CUSTOM_FACT_LABEL_MAX_LENGTH} characters.
        </p>
        {draft.custom.map((field, index) => (
          <div
            key={field.draftKey}
            className="grid min-w-0 gap-2 rounded-lg border border-border/60 p-2 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)_11rem_auto] sm:items-end"
            data-testid="edit-custom-field"
          >
            <label className="block min-w-0 text-sm font-medium">
              Label
              <input
                className={fieldClassName}
                maxLength={CUSTOM_FACT_LABEL_MAX_LENGTH}
                value={field.label}
                onChange={(event) =>
                  updateCustom(index, {
                    label: event.target.value,
                    source: sourceAfterEdit(field.source)
                  })
                }
              />
            </label>
            <label className="block min-w-0 text-sm font-medium">
              Value
              <input
                className={fieldClassName}
                maxLength={FACT_VALUE_MAX_LENGTH}
                value={field.value}
                onChange={(event) =>
                  updateCustom(index, {
                    value: event.target.value,
                    source: sourceAfterEdit(field.source)
                  })
                }
              />
            </label>
            <SourceSelect
              label={field.label || "own field"}
              value={field.source}
              onChange={(source) => updateCustom(index, { source })}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-11 justify-self-start"
              aria-label={`Remove field ${field.label || index + 1}`}
              onClick={() =>
                setDraft((current) => ({
                  ...current,
                  custom: current.custom.filter((_, position) => position !== index)
                }))
              }
            >
              <X className="size-4" aria-hidden="true" />
              <span className="sm:sr-only">Remove field</span>
            </Button>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={draft.custom.length >= CUSTOM_FACTS_MAX}
          onClick={() =>
            setDraft((current) => ({
              ...current,
              custom: [
                ...current.custom,
                {
                  draftKey: newCustomDraftKey(),
                  originalLabel: null,
                  label: "",
                  value: "",
                  source: "owner"
                }
              ]
            }))
          }
        >
          <Plus className="size-4" aria-hidden="true" />
          Add field
        </Button>
      </fieldset>

      {image ? (
        <section
          className="space-y-2 rounded-xl border border-border p-3"
          aria-labelledby="edit-image-heading"
        >
          <h3 id="edit-image-heading" className="text-sm font-semibold">
            BMW image
          </h3>
          <p className="text-xs text-muted">From the CarData archive.</p>
          <RemoveImageButton vehicleId={vehicleId} linkCount={image.linkCount} />
        </section>
      ) : null}

      <MutationStatus id={statusId} state={state} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending} aria-busy={pending} aria-describedby={statusId}>
          {pending ? "Saving…" : "Save"}
        </Button>
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function EditFactoryLauncher({
  vehicleId,
  vin,
  facts,
  image,
  className
}: {
  vehicleId: string;
  vin: string | null;
  facts: FactSnapshot[];
  image: { linkCount: number } | null;
  className?: string;
}) {
  return (
    <Launcher
      label="Edit"
      variant="outline"
      {...(className ? { className } : {})}
      title="Edit factory specification"
      description="Facts as the car left the factory, with where each value comes from."
    >
      {(onSaved, close) => (
        <EditFactsForm
          vehicleId={vehicleId}
          vin={vin}
          facts={facts}
          image={image}
          onSaved={onSaved}
          onCancel={close}
        />
      )}
    </Launcher>
  );
}
