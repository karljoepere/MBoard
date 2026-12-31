"use client";

import {
  FACTORY_SOURCE_LABELS,
  FACTORY_SOURCE_NAMES,
  MANUAL_FACTORY_SOURCES,
  OPTION_NAME_MAX_LENGTH,
  catalogueEntry,
  groupFactoryOptions,
  normalizeTypedOptionCode,
  optionMatchesQuery,
  type FactoryOptionView,
  type ManualFactorySource
} from "@mboard/domain";
import { ChevronDown, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { AddOptionListForm } from "@/components/factory/option-list";
import {
  FormDialog,
  MutationStatus,
  formDialogClassName,
  type MutationState
} from "@/components/maintenance/form-dialog";
import { Launcher } from "@/components/maintenance/launchers";
import { RowMenu, rowMenuButton } from "@/components/row-menu";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { sendJson, vehicleApiPath } from "@/lib/client/maintenance-forms";
import { useReturnFocus } from "@/lib/client/return-focus";
import { cn } from "@/lib/utils";

const hintClassName = "mt-1 block text-xs font-normal text-muted";
const TECHNICAL = "technical_market";

function optionPath(vehicleId: string, code?: string): string {
  return code
    ? vehicleApiPath(vehicleId, "factory-specification", "options", code)
    : vehicleApiPath(vehicleId, "factory-specification", "options");
}

// ---------------------------------------------------------------------------------------------
// Add option

function AddOptionForm({
  vehicleId,
  onSaved,
  onCancel
}: {
  vehicleId: string;
  onSaved: (message: string) => void;
  onCancel: () => void;
}) {
  const statusId = useId();
  const nameHintId = useId();
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [source, setSource] = useState<ManualFactorySource>("owner");
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const pending = state.kind === "pending";
  const normalized = normalizeTypedOptionCode(code);
  const known = normalized ? catalogueEntry(normalized) : null;
  const nameHint = !normalized
    ? "Required when the code isn't in the catalogue."
    : known
      ? `Catalogue name: ${known.name}. Leave empty to use it.`
      : "This code isn't in the catalogue, so it needs a name.";
  return (
    <form
      className="mt-5 space-y-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        if (!normalized) {
          setState({
            kind: "error",
            message: "An option code has four letters or digits, or three on older cars."
          });
          return;
        }
        if (!known && name.trim() === "") {
          setState({
            kind: "error",
            message: "This code isn't in the catalogue, so it needs a name."
          });
          return;
        }
        setState({ kind: "pending" });
        const result = await sendJson(optionPath(vehicleId), "POST", {
          code: normalized,
          name: name.trim() === "" ? null : name,
          source
        });
        if (!result.ok) {
          setState({ kind: "error", message: result.message });
          return;
        }
        onSaved(`Option ${normalized} added.`);
      }}
    >
      <label className="block text-sm font-medium">
        Code
        <span className={hintClassName}>
          Four letters or digits, as on the build sheet. Three on older cars: 210 is saved as 0210.
        </span>
        <input
          className={`${fieldClassName} w-32 font-mono uppercase`}
          value={code}
          maxLength={4}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          required
          onChange={(event) => setCode(event.target.value.toUpperCase())}
        />
      </label>
      <label className="block text-sm font-medium">
        Name
        <span id={nameHintId} className={hintClassName}>
          {nameHint}
        </span>
        <input
          className={fieldClassName}
          value={name}
          maxLength={OPTION_NAME_MAX_LENGTH}
          aria-describedby={nameHintId}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label className="block text-sm font-medium">
        Source
        <select
          className={fieldClassName}
          value={source}
          onChange={(event) => setSource(event.target.value as ManualFactorySource)}
        >
          {MANUAL_FACTORY_SOURCES.map((entry) => (
            <option key={entry} value={entry}>
              {FACTORY_SOURCE_NAMES[entry]}
            </option>
          ))}
        </select>
      </label>
      <MutationStatus id={statusId} state={state} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending} aria-busy={pending} aria-describedby={statusId}>
          {pending ? "Saving…" : "Add option"}
        </Button>
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------------------------
// Rename and remove

const optionMenuKey = (code: string) => `option-${code}`;

type RowAction = { kind: "rename" | "remove"; option: FactoryOptionView } | null;

function RenameForm({
  vehicleId,
  option,
  onDone
}: {
  vehicleId: string;
  option: FactoryOptionView;
  onDone: (message: string | null) => void;
}) {
  const statusId = useId();
  const hintId = useId();
  const [name, setName] = useState(option.nameOverride ?? option.name ?? "");
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const pending = state.kind === "pending";
  return (
    <form
      className="mt-5 space-y-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        if (!option.catalogueName && name.trim() === "") {
          setState({
            kind: "error",
            message: "This code isn't in the catalogue, so it needs a name."
          });
          return;
        }
        setState({ kind: "pending" });
        const result = await sendJson(optionPath(vehicleId, option.code), "PATCH", {
          name: name.trim() === "" ? null : name
        });
        if (!result.ok) {
          setState({ kind: "error", message: result.message });
          return;
        }
        onDone(`Option ${option.code} renamed.`);
      }}
    >
      <label className="block text-sm font-medium">
        Name
        <span id={hintId} className={hintClassName}>
          {option.catalogueName
            ? `Catalogue name: ${option.catalogueName}. Leave empty to use it.`
            : "This code isn't in the catalogue, so it needs a name."}
        </span>
        <input
          className={fieldClassName}
          value={name}
          maxLength={OPTION_NAME_MAX_LENGTH}
          aria-describedby={hintId}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <MutationStatus id={statusId} state={state} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending} aria-busy={pending} aria-describedby={statusId}>
          {pending ? "Saving…" : "Save name"}
        </Button>
        <Button type="button" variant="outline" disabled={pending} onClick={() => onDone(null)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function RemoveConfirm({
  vehicleId,
  option,
  onDone
}: {
  vehicleId: string;
  option: FactoryOptionView;
  onDone: (message: string | null) => void;
}) {
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const pending = state.kind === "pending";
  return (
    <div className="mt-5 space-y-3">
      <MutationStatus id="remove-option-status" state={state} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={pending}
          aria-busy={pending}
          className="bg-danger-strong hover:bg-danger-strong/85"
          onClick={async () => {
            setState({ kind: "pending" });
            const result = await sendJson(optionPath(vehicleId, option.code), "DELETE");
            if (!result.ok) {
              setState({ kind: "error", message: result.message });
              return;
            }
            onDone(`Option ${option.code} removed.`);
          }}
        >
          {pending ? "Working…" : "Remove option"}
        </Button>
        <Button type="button" variant="outline" disabled={pending} onClick={() => onDone(null)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Card

function OptionRow({
  option,
  onAction
}: {
  option: FactoryOptionView;
  onAction: (kind: "rename" | "remove") => void;
}) {
  return (
    <li className="flex min-w-0 items-center gap-3 py-1 pl-3 pr-1 sm:pl-4" data-testid="option-row">
      <span className="w-12 shrink-0 font-mono text-sm text-muted" data-testid="option-code">
        {option.code}
      </span>
      <span className="min-w-0 flex-1 break-words text-sm" data-testid="option-name">
        {option.name ?? <span className="text-muted">Name not known</span>}
        <span className="sr-only">, source {FACTORY_SOURCE_LABELS[option.source]}</span>
      </span>
      <RowMenu
        menuKey={optionMenuKey(option.code)}
        accessibleName={`Actions for option ${option.code}`}
        menuLabel={`Option ${option.code}`}
        items={[
          { label: "Rename", onSelect: () => onAction("rename") },
          { label: "Remove", destructive: true, onSelect: () => onAction("remove") }
        ]}
      />
    </li>
  );
}

export function OptionCodesCard({
  vehicleId,
  options
}: {
  vehicleId: string;
  options: FactoryOptionView[];
}) {
  const router = useRouter();
  const searchId = useId();
  const [query, setQuery] = useState("");
  const [showTechnical, setShowTechnical] = useState(false);
  const [action, setAction] = useState<RowAction>(null);
  // Rename and Remove are opened from the menu of a row.
  const { trigger, onCloseAutoFocus } = useReturnFocus(action !== null);
  const [message, setMessage] = useState("");
  const searching = query.trim() !== "";
  const matching = options.filter((option) => optionMatchesQuery(option, query));
  const groups = groupFactoryOptions(matching);
  const technicalCount = options.filter((option) => option.group === TECHNICAL).length;
  const visible = groups.filter((group) => searching || showTechnical || group.group !== TECHNICAL);

  const finish = (done: string | null) => {
    setAction(null);
    if (done) {
      setMessage(done);
      router.refresh();
    }
  };

  return (
    <section
      className="min-w-0 rounded-2xl border border-border bg-surface/80 shadow-card"
      aria-labelledby="option-codes-heading"
      data-testid="option-codes"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
        <h2 id="option-codes-heading" className="text-lg font-semibold">
          Option codes <span className="text-muted tabular-nums">({options.length})</span>
        </h2>
        <div className="flex flex-wrap gap-2">
          <Launcher
            label="Add option"
            variant="outline"
            size="sm"
            title="Add option"
            description="An option code from the build sheet or the BMW AIR report."
          >
            {(onSaved, close) => (
              <AddOptionForm vehicleId={vehicleId} onSaved={onSaved} onCancel={close} />
            )}
          </Launcher>
          <Launcher
            label="Add several"
            variant="outline"
            size="sm"
            title="Add several options"
            description="Paste a list and check the codes found in it. Nothing is saved until you add them."
          >
            {(onSaved, close) => (
              <AddOptionListForm
                vehicleId={vehicleId}
                options={options}
                onSaved={onSaved}
                onCancel={close}
              />
            )}
          </Launcher>
        </div>
      </div>
      <span role="status" className="sr-only">
        {message}
      </span>
      {options.length > 0 ? (
        <div className="px-4 pb-3 sm:px-5">
          <label htmlFor={searchId} className="sr-only">
            Search code or name
          </label>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 mt-0.5 size-4 -translate-y-1/2 text-muted"
              aria-hidden="true"
            />
            <input
              id={searchId}
              type="search"
              className={`${fieldClassName} pl-9`}
              placeholder="Search code or name"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        </div>
      ) : (
        <p className="px-4 pb-5 text-sm text-muted sm:px-5">No option codes yet.</p>
      )}
      {searching && matching.length === 0 ? (
        <p className="px-4 pb-5 text-sm text-muted sm:px-5" data-testid="options-no-match">
          No option matches “{query.trim()}”.
        </p>
      ) : null}
      {visible.map((group) => (
        <div
          key={group.group}
          className="border-t border-border/60"
          data-testid={`option-group-${group.group}`}
        >
          <h3 className="px-4 pb-1 pt-3 text-xs font-semibold uppercase tracking-[0.12em] text-muted sm:px-5">
            {group.label}
          </h3>
          <ul className="pb-2" aria-label={group.label}>
            {group.options.map((option) => (
              <OptionRow
                key={option.code}
                option={option}
                onAction={(kind) => {
                  trigger.current = rowMenuButton(optionMenuKey(option.code));
                  setAction({ kind, option });
                }}
              />
            ))}
          </ul>
        </div>
      ))}
      {!searching && technicalCount > 0 ? (
        <div className="border-t border-border/60 p-2">
          <button
            type="button"
            className="flex min-h-11 w-full items-center gap-2 rounded-xl px-2 text-left text-sm font-medium text-accent hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-expanded={showTechnical}
            data-testid="technical-toggle"
            onClick={() => setShowTechnical((value) => !value)}
          >
            <ChevronDown
              className={cn("size-4 transition-transform", showTechnical && "rotate-180")}
              aria-hidden="true"
            />
            {showTechnical
              ? `Hide technical and market codes (${technicalCount})`
              : `Show technical and market codes (${technicalCount})`}
          </button>
        </div>
      ) : null}

      <FormDialog
        open={action?.kind === "rename"}
        onOpenChange={(open) => (open ? undefined : finish(null))}
        title={action ? `Rename ${action.option.code}` : "Rename"}
        description="The name shown for this option code."
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {action?.kind === "rename" ? (
          <RenameForm vehicleId={vehicleId} option={action.option} onDone={finish} />
        ) : null}
      </FormDialog>
      <Sheet
        open={action?.kind === "remove"}
        onOpenChange={(open) => (open ? undefined : finish(null))}
      >
        <SheetContent
          role="alertdialog"
          className={cn(formDialogClassName, "max-md:top-auto max-md:rounded-t-3xl")}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <SheetTitle>Remove option {action?.option.code}?</SheetTitle>
          <SheetDescription asChild>
            <div className="mt-1 space-y-2 text-sm text-muted">
              <p>
                {action?.option.name ? `${action.option.name}. ` : ""}
                {action?.option.source === "cardata_archive"
                  ? "It came from the CarData archive; importing the archive again adds it back."
                  : "It was entered by hand."}
              </p>
            </div>
          </SheetDescription>
          {action?.kind === "remove" ? (
            <RemoveConfirm vehicleId={vehicleId} option={action.option} onDone={finish} />
          ) : null}
        </SheetContent>
      </Sheet>
    </section>
  );
}
