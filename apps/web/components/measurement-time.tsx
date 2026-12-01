import type { MeasurementStamp } from "@/lib/time-format";

/**
 * A measurement's visible age (relative while newer than seven days, otherwise its date) as a
 * `<time>` element whose tooltip is the exact Europe/Tallinn time (M5d).
 */
export function MeasurementTime({ stamp }: { stamp: MeasurementStamp }) {
  return (
    <time
      dateTime={stamp.dateTime}
      title={`${stamp.exact} (Tallinn time)`}
      data-testid="measurement-time"
    >
      {stamp.text}
    </time>
  );
}

/**
 * Text that contains a measurement age, for example "BMW (2 h ago)" (M6 follow-up) or "BMW · 2 h
 * ago"; the (last) age is rendered as a `<time>` element. With `announceExact` (for text that
 * screen readers read directly, without a separate accessible version) the exact time follows as
 * screen-reader-only text.
 */
export function StampedText({
  text,
  stamp,
  announceExact = false
}: {
  text: string;
  stamp?: MeasurementStamp | null | undefined;
  announceExact?: boolean;
}) {
  const at = stamp ? text.lastIndexOf(stamp.text) : -1;
  if (!stamp || at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <MeasurementTime stamp={stamp} />
      {text.slice(at + stamp.text.length)}
      {announceExact ? (
        <span className="sr-only">{`, measured ${stamp.exact} Tallinn time`}</span>
      ) : null}
    </>
  );
}
