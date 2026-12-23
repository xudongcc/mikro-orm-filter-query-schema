import * as fc from "fast-check";
import { expect, it } from "vitest";

import { FilterQuerySchemaBuilder } from "../src/index.js";

interface Ticket {
  id: string;
  rank: number;
  ranking: number;
  title: string;
  project: { id: string; rank: number };
}

it("keeps both bounds for aliases targeting the same path, including nested groups", async () => {
  const schema = new FilterQuerySchemaBuilder<Ticket>()
    .addField({ field: "from", type: "number", replacement: "project.rank" })
    .addField({ field: "until", type: "number", replacement: "project.rank" })
    .addField({ field: "projectId", type: "string", replacement: "project.id" })
    .build();
  await fc.assert(
    fc.property(fc.integer(), fc.integer(), (a, b) => {
      const from = { $gte: Math.min(a, b) };
      const until = { $lt: Math.max(a, b) };
      expect(schema.parse({ $not: { from, until, projectId: "p" } })).toEqual({
        $not: {
          $and: [
            { project: { rank: from, id: "p" } },
            { project: { rank: until } },
          ],
        },
      });
    }),
  );
});

it("preserves direct fields and aliases in either registration order", () => {
  const direct = { field: "rank", type: "number" } as const;
  const alias = { field: "low", type: "number", replacement: "rank" } as const;
  for (const schema of [
    new FilterQuerySchemaBuilder<Ticket>()
      .addField(direct)
      .addField(alias)
      .build(),
    new FilterQuerySchemaBuilder<Ticket>()
      .addField(alias)
      .addField(direct)
      .build(),
  ]) {
    const rank = { $lt: 10 };
    const low = { $gte: 5 };
    expect(schema.parse({ rank, low })).toEqual({
      $and: expect.arrayContaining([{ rank }, { rank: low }]),
    });
  }
});

it("keeps parent and child predicates separate", () => {
  const schema = new FilterQuerySchemaBuilder<Ticket>()
    .addField({ field: "project", type: "string" })
    .addField({ field: "projectId", type: "string", replacement: "project.id" })
    .build();
  const reversed = new FilterQuerySchemaBuilder<Ticket>()
    .addField({ field: "projectId", type: "string", replacement: "project.id" })
    .addField({ field: "project", type: "string" })
    .build();
  expect(reversed.parse({ projectId: "p", project: null })).toEqual({
    $and: [{ project: { id: "p" } }, { project: null }],
  });
  expect(schema.parse({ project: null, projectId: "p" })).toEqual({
    $and: [{ project: null }, { project: { id: "p" } }],
  });
});

it("distinguishes path segments from shared prefixes", () => {
  const schema = new FilterQuerySchemaBuilder<Ticket>()
    .addField({ field: "rank", type: "number" })
    .addField({ field: "ranking", type: "number" })
    .build();
  const reversed = new FilterQuerySchemaBuilder<Ticket>()
    .addField({ field: "ranking", type: "number" })
    .addField({ field: "rank", type: "number" })
    .build();
  const input = { rank: 1, ranking: 2 };
  expect(schema.parse(input)).toStrictEqual(input);
  expect(reversed.parse(input)).toStrictEqual(input);
});

it("maps only full-text operands to the configured path", () => {
  const schema = new FilterQuerySchemaBuilder<Ticket>()
    .addField({ field: "title", type: "string", fulltext: "title" })
    .build();
  for (const title of [null, "abc", { $ne: "abc" }]) {
    expect(schema.parse({ title })).toStrictEqual({ title });
  }
  expect(schema.parse({ title: { $fulltext: "t", $eq: "abc" } })).toEqual({
    $and: [{ title: { $fulltext: "t" } }, { title: { $eq: "abc" } }],
  });
});

it("rejects primary keys, null and arrays returned by callbacks", () => {
  const schema = new FilterQuerySchemaBuilder<Ticket>()
    // @ts-expect-error Primary keys cannot be merged into a filter object.
    .addField({ field: "key", type: "string", replacement: () => "abc" })
    // @ts-expect-error null is a valid operand but not a predicate.
    .addField({ field: "empty", type: "string", replacement: () => null })
    .addField({
      field: "keys",
      type: "string",
      // @ts-expect-error Return an explicit logical group instead of a top-level array.
      replacement: () => [{ id: "abc" }],
    })
    .build();
  expect(() => schema.parse({ key: "a" })).toThrow("must return an object");
  expect(() => schema.parse({ empty: null })).toThrow("must return an object");
  expect(() => schema.parse({ keys: "a" })).toThrow("must return an object");
});
