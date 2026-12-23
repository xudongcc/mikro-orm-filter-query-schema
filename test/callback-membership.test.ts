import * as fc from "fast-check";
import { expect, expectTypeOf, it } from "vitest";

import { FilterQuerySchemaBuilder } from "../src/index.js";

const schema = new FilterQuerySchemaBuilder<{ title: string | null }>()
  .addField({
    field: "text",
    type: "string",
    array: true,
    replacement: ({ operator, value }) => {
      if (operator === "$in" || operator === "$nin") {
        expectTypeOf(value).toEqualTypeOf<(string | null)[]>();
      } else if (operator === "$contains" || operator === "$overlap") {
        expectTypeOf(value).toEqualTypeOf<string[]>();
      } else if (operator === "$eq" || operator === "$ne") {
        expectTypeOf(value).toEqualTypeOf<string | null>();
      }
      return { title: { [operator]: value } };
    },
  })
  .build();

it.each(["$in", "$nin"] as const)(
  "passes every %s member to replacements, including nulls",
  async (operator) => {
    const members = fc.array(fc.option(fc.string()), { maxLength: 8 });
    await fc.assert(
      fc.property(members, members, (before, after) => {
        const values = [...before, null, ...after];
        const input = { text: { [operator]: values } };
        expect(schema.parse(input)).toStrictEqual({
          title: { [operator]: values },
        });
      }),
    );
  },
);

it.each(["$contains", "$overlap"] as const)(
  "only accepts non-null %s members",
  (operator) => {
    const values = { [operator]: ["a", "b"] };
    expect(schema.parse({ text: values })).toStrictEqual({ title: values });
    expect(
      schema.safeParse({ text: { [operator]: ["a", null] } }).success,
    ).toBe(false);
  },
);

it("requires a null check even when narrowing a scalar callback with Array.isArray", () => {
  const scalar = new FilterQuerySchemaBuilder<{ name: string | null }>()
    .addField({
      field: "q",
      type: "string",
      replacement: ({ operator, value }) => ({
        name: {
          [operator]: Array.isArray(value)
            ? value.map((item) => {
                expectTypeOf(item).toEqualTypeOf<string | null>();
                return item?.trim() ?? null;
              })
            : value,
        },
      }),
    })
    .build();
  expect(scalar.parse({ q: { $in: [" example ", null] } })).toEqual({
    name: { $in: ["example", null] },
  });
});
