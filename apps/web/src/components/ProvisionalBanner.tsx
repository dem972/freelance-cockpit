import { CalendarClock } from "lucide-react";
import { provisionalMessage } from "@fc/engine";

/** Shown while the year has no rate table of its own (see `getRateTable`). */
export function ProvisionalBanner({ year }: { year: number }) {
  const message = provisionalMessage(year);
  if (message === null) return null;
  return (
    <div
      role="status"
      className="flex items-start gap-2 rounded-xl bg-warning-bg p-4 text-sm font-medium text-warning-fg"
    >
      <CalendarClock className="mt-0.5 size-4 shrink-0" />
      {message}
    </div>
  );
}
