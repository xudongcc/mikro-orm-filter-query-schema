import { FilterQuerySchemaBuilder } from "../src/filter-query-schema-builder.js";

interface Event {
  dueDate: string;
  startsAt: Date;
}

describe("calendar dates", () => {
  const schema = new FilterQuerySchemaBuilder<Event>()
    .addField({ field: "due_date", replacement: "dueDate", type: "date" })
    .build();

  it("preserves leap days, ranges and lists as calendar strings", () => {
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

  it.each(["2027-02-29", "2028-02-29T12:00:00Z", "-1d", new Date()])(
    "rejects %p in direct and comparison operands",
    (value) => {
      for (const operand of [
        value,
        { $lt: value },
        { $in: [value] },
        { $between: ["2027-01-01", value] },
      ]) {
        expect(schema.safeParse({ due_date: operand }).success).toBe(false);
      }
    },
  );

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
