import { describe, expect, it } from "vitest";
import { RateTable } from "./rates.js";

describe("RateTable", () => {
  it("rejects a rate without source", () => {
    const result = RateTable.safeParse({
      year: 2026,
      rates: { example: { unit: "rate", value: 0.1, verified_on: "2026-01-01" } },
    });
    expect(result.success).toBe(false);
  });

  it("accepts a sourced rate", () => {
    const result = RateTable.safeParse({
      year: 2026,
      rates: {
        example: {
          unit: "rate",
          value: 0.1,
          source_url: "https://www.urssaf.fr/",
          verified_on: "2026-01-01",
          note: "Exemple.",
        },
      },
    });
    expect(result.success).toBe(true);
  });

  it("rejects a rate without note", () => {
    const result = RateTable.safeParse({
      year: 2026,
      rates: {
        example: {
          unit: "rate",
          value: 0.1,
          source_url: "https://www.urssaf.fr/",
          verified_on: "2026-01-01",
        },
      },
    });
    expect(result.success).toBe(false);
  });

  it("keeps the conflict flag so the UI can show it", () => {
    const result = RateTable.parse({
      year: 2026,
      rates: {
        example: {
          unit: "eur",
          value: 1,
          source_url: "https://www.urssaf.fr/",
          verified_on: "2026-01-01",
          note: "Deux sources divergent.",
          flag: "conflict",
        },
      },
    });
    expect(result.rates.example?.flag).toBe("conflict");
  });
});
