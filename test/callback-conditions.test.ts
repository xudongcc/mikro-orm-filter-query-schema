import * as fc from "fast-check";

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
