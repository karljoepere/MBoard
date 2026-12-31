"use client";

import {
  FACTORY_SOURCE_NAMES,
  MANUAL_FACTORY_SOURCES,
  OPTION_NAME_MAX_LENGTH,
  type FactoryOptionView,
  type ManualFactorySource
} from "@mboard/domain";
import { useEffect, useId, useRef, useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { MutationStatus, type MutationState } from "@/components/maintenance/form-dialog";
import { Button } from "@/components/ui/button";
import {
  checkOptionList,
  optionCountText,
  optionListBody,
  optionsAddedMessage,
  type CheckedOptionList
} from "@/lib/client/factory-forms";
import { sendJson, vehicleApiPath } from "@/lib/client/maintenance-forms";

const hintClassName = "mt-1 block text-xs font-normal text-muted";

/**
 * "Add several" (M12i): paste a list, check what was found, then save it in one request. The text
 * can hold anything around the codes; only the codes are read, and nothing is saved before the
 * check.
 */
export function AddOptionListForm({
  vehicleId,
  options,
  onSaved,
  onCancel
}: {
  vehicleId: string;
  options: readonly FactoryOptionView[];
  onSaved: (message: string) => void;
  onCancel: () => void;
}) {
  const ids = useId();
  const [text, setText] = useState("");
  const [source, setSource] = useState<ManualFactorySource>("owner");
  const [checked, setChecked] = useState<CheckedOptionList | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set());
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const pending = state.kind === "pending";
  const heading = useRef<HTMLHeadingElement>(null);
  const textBox = useRef<HTMLTextAreaElement>(null);
  const nameFields = useRef(new Map<string, HTMLInputElement>());

  // The check replaces the text box, so focus goes with it.
  useEffect(() => {
    if (checked) heading.current?.focus();
  }, [checked]);

  if (!checked)
    return (
      <form
        className="mt-5 space-y-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const result = checkOptionList(text, options);
          if (!result.ok) {
            setState({ kind: "error", message: result.message });
            return;
          }
          setState({ kind: "idle" });
          setChecked(result.value);
        }}
      >
        <label className="block text-sm font-medium">
          Option codes
          <span id={`${ids}-hint`} className={hintClassName}>
            Paste the list from a build sheet or a website. MBoard finds the codes in it: three or
            four letters or digits, at least one of them a digit. Other words are ignored.
          </span>
          <textarea
            ref={textBox}
            className={`${fieldClassName} min-h-40 py-2 font-mono`}
            value={text}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            aria-describedby={`${ids}-hint ${ids}-status`}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <MutationStatus id={`${ids}-status`} state={state} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit">Check codes</Button>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    );

  const unnamed = checked.unnamed.filter((code) => !leftOut.has(code));
  const count = checked.known.length + unnamed.length;
  const found = checked.known.length + checked.unnamed.length + checked.listed.length;
  return (
    <form
      className="mt-5 space-y-4 text-sm"
      noValidate
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending || count === 0) return;
        const body = optionListBody(checked, names, leftOut, source);
        if (!body.ok) {
          setState({ kind: "error", message: body.message });
          nameFields.current.get(body.code)?.focus();
          return;
        }
        setState({ kind: "pending" });
        const result = await sendJson(
          vehicleApiPath(vehicleId, "factory-specification", "option-list"),
          "POST",
          body.value
        );
        if (!result.ok) {
          setState({ kind: "error", message: result.message });
          return;
        }
        onSaved(optionsAddedMessage(Number(result.meta.added), Number(result.meta.skipped)));
      }}
    >
      <h3 ref={heading} tabIndex={-1} className="font-semibold outline-none">
        {found} {found === 1 ? "code" : "codes"} found
      </h3>
      {checked.unnamed.length > 0 ? (
        <section aria-labelledby={`${ids}-unnamed`} data-testid="option-list-unnamed">
          <h4 id={`${ids}-unnamed`} className="font-medium">
            Not in the catalogue
          </h4>
          <p className="text-xs text-muted">
            Give each a name, or leave it out if it isn&apos;t an option code.
          </p>
          <ul className="mt-2 space-y-2">
            {checked.unnamed.map((code) => {
              const out = leftOut.has(code);
              return (
                <li key={code} className="flex min-w-0 items-center gap-2">
                  <span className="w-12 shrink-0 font-mono text-muted">{code}</span>
                  {out ? (
                    <span className="min-w-0 flex-1 text-muted">Left out</span>
                  ) : (
                    <input
                      ref={(element) => {
                        if (element) nameFields.current.set(code, element);
                        else nameFields.current.delete(code);
                      }}
                      className={`${fieldClassName} mt-0 min-w-0 flex-1`}
                      aria-label={`Name of ${code}`}
                      placeholder="Name"
                      maxLength={OPTION_NAME_MAX_LENGTH}
                      value={names[code] ?? ""}
                      onChange={(event) => setNames({ ...names, [code]: event.target.value })}
                    />
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11 shrink-0"
                    aria-label={out ? `Add ${code} after all` : `Leave out ${code}`}
                    onClick={() => {
                      const next = new Set(leftOut);
                      if (out) next.delete(code);
                      else next.add(code);
                      setLeftOut(next);
                      setState({ kind: "idle" });
                    }}
                  >
                    {out ? "Undo" : "Leave out"}
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      {checked.known.length > 0 ? (
        <CodeList
          id={`${ids}-known`}
          testId="option-list-known"
          title="Will be added"
          rows={checked.known}
        />
      ) : null}
      {checked.listed.length > 0 ? (
        <CodeList
          id={`${ids}-listed`}
          testId="option-list-listed"
          title="Already added"
          rows={checked.listed}
          muted
        />
      ) : null}
      {count > 0 ? (
        <label className="block font-medium">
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
      ) : null}
      <MutationStatus id={`${ids}-status`} state={state} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending || count === 0} aria-busy={pending}>
          {pending ? "Saving…" : count === 0 ? "Nothing to add" : `Add ${optionCountText(count)}`}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() => {
            setChecked(null);
            setState({ kind: "idle" });
            requestAnimationFrame(() => textBox.current?.focus());
          }}
        >
          Back to the text
        </Button>
      </div>
    </form>
  );
}

function CodeList({
  id,
  testId,
  title,
  rows,
  muted = false
}: {
  id: string;
  testId: string;
  title: string;
  rows: ReadonlyArray<{ code: string; name: string | null }>;
  muted?: boolean;
}) {
  return (
    <section aria-labelledby={id} data-testid={testId}>
      <h4 id={id} className="font-medium">
        {title} <span className="text-muted tabular-nums">({rows.length})</span>
      </h4>
      <ul className="mt-1 space-y-1">
        {rows.map(({ code, name }) => (
          <li key={code} className="flex min-w-0 gap-2">
            <span className="w-12 shrink-0 font-mono text-muted">{code}</span>
            <span className={`min-w-0 flex-1 break-words ${muted ? "text-muted" : ""}`}>
              {name ?? "Name not known"}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
