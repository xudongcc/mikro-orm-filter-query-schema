import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { FilterQuerySchemaBuilder } from "../src/index.js";

interface Event {
  startsAt: Date;
  title: string;
}

describe("callback conditions", () => {
  const schema = new FilterQuerySchemaBuilder<Event>()
    .addField({
      field: "when",
      type: "datetime",
      replacement: ({ operator, value }) => ({
        startsAt: { [operator]: value },
      }),
    })
    .addField({ field: "startsAt", type: "datetime" })
    .addField({ field: "title", type: "string" })
    .build();

  it("retains both bounds of a range at any logical depth", async () => {
    const day = fc
      .date({
        min: new Date("2000-01-01"),
        max: new Date("2099-12-31"),
        noInvalidDate: true,
      })
      .map((d) => d.toISOString().slice(0, 10));
    await fc.assert(
      fc.property(day, day, (a, b) => {
        const [min, max] = [a, b].sort();
        const value = { when: { $between: [min, max] } };
        const expected = {
          $and: [{ startsAt: { $gte: min } }, { startsAt: { $lte: max } }],
        };
        expect(schema.parse(value)).toEqual(expected);
        expect(schema.parse({ $or: [{ $not: value }] })).toEqual({
          $or: [{ $not: expected }],
        });
      }),
    );
  });

  it("preserves a Date instance as an exact comparison", () => {
    const when = new Date("2028-02-29T10:15:00Z");
    expect(schema.parse({ when })).toEqual({ startsAt: { $eq: when } });
  });

  it("preserves a direct condition registered after the callback and keeps disjoint keys flat", () => {
    const when = "2026-02-01";
    expect(schema.parse({ when, startsAt: null })).toEqual({
      $and: [{ startsAt: null }, { startsAt: { $eq: when } }],
    });
    expect(schema.parse({ title: "a", when })).toEqual({
      title: "a",
      startsAt: { $eq: when },
    });
  });

  it("keeps two logical expressions with the same key", () => {
    const keywords = new FilterQuerySchemaBuilder<Event>()
      .addField({
        field: "keyword",
        type: "string",
        replacement: ({ operator, value }) => ({
          $or: [{ title: { [operator]: value } }],
        }),
      })
      .build();
    expect(keywords.parse({ keyword: { $in: ["a"], $nin: ["b"] } })).toEqual({
      $and: [
        { $or: [{ title: { $in: ["a"] } }] },
        { $or: [{ title: { $nin: ["b"] } }] },
      ],
    });
  });
});

it("retains both symbol-keyed conditions", () => {
  const rawKey = Symbol("raw");
  const schema = new FilterQuerySchemaBuilder<Record<symbol, string>>()
    .addField({
      field: "keyword",
      type: "string",
      replacement: ({ value }) => ({ [rawKey]: String(value) }),
    })
    .build();
  expect(schema.parse({ keyword: { $eq: "yes", $ne: "no" } })).toEqual({
    $and: [{ [rawKey]: "yes" }, { [rawKey]: "no" }],
  });
});

it("preserves escaped prefix comparisons and rejects direct $like input", async () => {
  const schema = new FilterQuerySchemaBuilder<Event>()
    .addField({
      field: "text",
      type: "string",
      prefix: true,
      replacement: ({ operator, value }) => ({ title: { [operator]: value } }),
    })
    .build();
  expect(schema.safeParse({ text: { $like: "%" } }).success).toBe(false);
  await fc.assert(
    fc.property(fc.string(), (prefix) => {
      const input = prefix + "_%\\";
      const literal = Array.from(input, (char) =>
        ["%", "_", "\\"].includes(char) ? "\\" + char : char,
      ).join("");
      expect(schema.parse({ text: { $prefix: input } })).toEqual({
        title: { $like: literal + "%" },
      });
    }),
  );
});

it("preserves a callback clause if only one key overlaps", () => {
  const schema = new FilterQuerySchemaBuilder<Event>()
    .addField({ field: "title", type: "string" })
    .addField({
      field: "when",
      type: "datetime",
      replacement: ({ operator, value }) => ({
        startsAt: { [operator]: value },
        title: "second",
      }),
    })
    .build();
  for (const when of [null, { $gt: "2028-02-29" }, { $lt: "2028-03-01" }]) {
    expect(schema.parse({ title: "first", when })).toEqual({
      $and: [
        { title: "first" },
        { title: "second", startsAt: when ?? { $eq: null } },
      ],
    });
  }
});
