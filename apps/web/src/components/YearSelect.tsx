import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { selectableYears } from "@/lib/year";

/** Lets January users finish the previous year. Hidden while there is only one year. */
export function YearSelect({ year, onYear }: { year: number; onYear: (year: number) => void }) {
  const years = selectableYears();
  if (years.length < 2) return null;
  return (
    <Select
      value={String(year)}
      onValueChange={(v) => {
        onYear(Number(v));
      }}
    >
      <SelectTrigger size="sm" aria-label="Année affichée">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {years.map((y) => (
          <SelectItem key={y} value={String(y)}>
            {y}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
