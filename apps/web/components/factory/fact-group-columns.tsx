import { Children, type ReactNode } from "react";

/**
 * The fact group cards in two flowing columns (M11b follow-up): CSS columns, so a short card
 * stacks right under the one above it instead of sitting in a row as tall as its neighbour. DOM
 * and tab order run down the first column, then the second. One column below each page's
 * breakpoint, and one column when there is only one group.
 */
const LAYOUT = {
  /** The owner's Factory Specification page: two columns from 1024 px, 16 px gaps. */
  page: {
    columns: "lg:columns-2 lg:gap-x-4",
    item: "[&>*]:mb-4 [&>*]:break-inside-avoid [&>*:last-child]:mb-0"
  },
  /** The guest page's narrower column: two columns from 640 px, 12 px gaps. */
  guest: {
    columns: "sm:columns-2 sm:gap-x-3",
    item: "[&>*]:mb-3 [&>*]:break-inside-avoid [&>*:last-child]:mb-0"
  }
} as const;

export function FactGroupColumns({
  layout,
  children,
  testId
}: {
  layout: keyof typeof LAYOUT;
  children: ReactNode;
  testId?: string;
}) {
  const { columns, item } = LAYOUT[layout];
  const several = Children.count(children) > 1;
  return (
    <div className={several ? `${columns} ${item}` : item} data-testid={testId}>
      {children}
    </div>
  );
}
