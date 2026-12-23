import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { FilterQuerySchemaBuilder } from "../src/filter-query-schema-builder.js";
import { parseRelativeDate } from "../src/index.js";

interface Event {
  dueDate: string;
  startsAt: Date;
}

describe("calendar dates", () => {
  const createSchema = () =>
    new FilterQuerySchemaBuilder<Event>()
      .addField({ field: "due_date", replacement: "dueDate", type: "date" })
      .build();

  it("preserves leap days, ranges and lists as calendar strings", () => {
    const schema = createSchema();
    const day = "2028-02-29";
    expect(schema.parse({ due_date: day })).toEqual({ dueDate: day });
    expect(
      schema.parse({ due_date: { $between: [day, "2028-03-01"] } }),
    ).toEqual({
      dueDate: { $gte: day, $lte: "2028-03-01" },
    });
    expect(schema.parse({ due_date: { $in: [day, null] } })).toEqual({
      dueDate: { $in: [day, null] },
    });
  });

  it.each(["-1d", "+2w", "1M", "0y"])(
    "accepts %s on calendar fields",
    (offset) => {
      expect(
        createSchema().parse({
          due_date: { $between: [offset, "2028-03-01"] },
        }),
      ).toEqual({ dueDate: { $gte: offset, $lte: "2028-03-01" } });
    },
  );

  it.each([
    "2027-02-29",
    "2028-02-29T12:00:00Z",
    "-1h",
    "1m",
    "1s",
    "1month",
    "9007199254740991y",
    new Date(),
  ])("rejects %p in direct and comparison operands", (value) => {
    const schema = createSchema();
    for (const operand of [
      value,
      { $lt: value },
      { $in: [value] },
      { $between: ["2027-01-01", value] },
    ]) {
      expect(schema.safeParse({ due_date: operand }).success).toBe(false);
    }
  });

  it("distinguishes calendar dates and timestamps in the same filter", () => {
    const mixed = new FilterQuerySchemaBuilder<Event>()
      .addField({ field: "dueDate", type: "date" })
      .addField({ field: "startsAt", type: "datetime" })
      .build();
    const input = {
      dueDate: "2028-02-29",
      startsAt: "2028-02-28T23:00:00-08:00",
    };
    expect(mixed.parse(input)).toEqual(input);
  });
});

it("extracts validated amounts without evaluating a date", () => {
  expect(parseRelativeDate(" -7 d ", "date")).toEqual({
    amount: -7,
    unit: "d",
  });
  expect(parseRelativeDate("+1M", "datetime")).toEqual({
    amount: 1,
    unit: "M",
  });
  expect(parseRelativeDate("1m", "datetime")).toEqual({ amount: 1, unit: "m" });
  expect(parseRelativeDate("1m", "date")).toBeUndefined();
  expect(parseRelativeDate("x1d", "date")).toBeUndefined();
  expect(parseRelativeDate("2147483647s", "datetime")).toEqual({
    amount: 2_147_483_647,
    unit: "s",
  });
  expect(parseRelativeDate("2147483648s", "datetime")).toBeUndefined();
});

it("parses signed offsets within the integer range for the declared field type", async () => {
  const limit = 2_147_483_647;
  await fc.assert(
    fc.property(
      fc.oneof(
        fc.integer(),
        fc.constantFrom(-limit - 1, -limit, limit, limit + 1),
      ),
      fc.constantFrom("s", "m", "h", "d", "w", "M", "y"),
      fc.constantFrom("date", "datetime"),
      (amount, unit, type) => {
        const signed = amount < 0 ? String(amount) : `+${amount}`;
        const input = `  ${signed}  ${unit}  `;
        const allowed =
          type === "datetime" || ["d", "w", "M", "y"].includes(unit);
        expect(parseRelativeDate(input, type)).toEqual(
          allowed && Math.abs(amount) <= limit ? { amount, unit } : undefined,
        );
      },
    ),
  );
});

it.each(["date", "datetime"] as const)(
  "rejects array declarations for %s when building the schema",
  (type) => {
    const builder = new FilterQuerySchemaBuilder<Event>()
      // @ts-expect-error Temporal fields must be scalar, including aliases.
      .addField({ field: "times", type, array: true, replacement: "startsAt" });
    expect(() => builder.build()).toThrow(
      `Field "times" of type "${type}" must be scalar. Remove array: true.`,
    );
  },
);

it("preserves temporal lists and range operands on scalar fields", async () => {
  const schema = new FilterQuerySchemaBuilder<Event>()
    .addField({ field: "dueDate", type: "date", array: false })
    .addField({ field: "startsAt", type: "datetime", array: false })
    .build();
  const offset = fc.integer({ min: -365, max: 365 }).map((n) => `${n}d`);
  await fc.assert(
    fc.property(
      fc.constantFrom("dueDate", "startsAt"),
      fc.constantFrom("$in", "$nin", "$between"),
      offset,
      offset,
      (field, operator, start, end) => {
        const input = { [field]: { [operator]: [start, end] } };
        expect(schema.parse(input)).toEqual(
          operator === "$between"
            ? { [field]: { $gte: start, $lte: end } }
            : input,
        );
      },
    ),
  );
});

it.each([
  ["string", "abc"],
  ["number", 42],
  ["boolean", false],
] as const)("keeps array operators for %s fields", (type, value) => {
  const schema = new FilterQuerySchemaBuilder<{ items: unknown[] }>()
    .addField({ field: "items", type, array: true })
    .build();
  const input = { items: { $contains: [value], $overlap: [value] } };
  expect(schema.parse(input)).toEqual(input);
});
