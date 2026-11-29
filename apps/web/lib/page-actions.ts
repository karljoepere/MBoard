/**
 * Page-level action buttons (History, Maintenance). Below the desktop breakpoint (1024 px) two
 * actions form one row of two equal-width columns that fills the width; from `lg` they keep the
 * unchanged wrapping row of content-width buttons.
 */
export const pageActionRowClassName =
  "mb-4 grid grid-cols-2 gap-2 lg:flex lg:flex-wrap lg:items-center";

/** Trigger classes for a button inside `pageActionRowClassName`. */
export const pageActionButtonClassName = "w-full px-3 lg:w-auto lg:px-4";
