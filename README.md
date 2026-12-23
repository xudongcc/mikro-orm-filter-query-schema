# mikro-orm-filter-query-schema

A Zod-based schema builder for validating MikroORM filter queries with configurable security limits.

## Installation

Version 2 is ESM-only. Use `import` in place of CommonJS `require()`.

```bash
npm install mikro-orm-filter-query-schema
# or
pnpm add mikro-orm-filter-query-schema
# or
yarn add mikro-orm-filter-query-schema
```

## Features

- Build type-safe Zod schemas for MikroORM `FilterQuery`
- Configurable security limits to prevent DoS attacks
- Support for all MikroORM comparison operators
- Inclusive `$between` range shorthand for number, date and datetime fields
- Relative date offsets such as `-7d`, `1h`, and `+2w`
- Field whitelist validation
- Nested logical operators (`$and`, `$or`, `$not`)
- Field name replacement (string path or callback function)
- Configurable operator value transformations during validation

## Usage

### Basic Usage

```typescript
import { FilterQuerySchemaBuilder } from "mikro-orm-filter-query-schema";

interface User {
  id: number;
  name: string;
  age: number;
  isActive: boolean;
  roles: string[];
}

const schema = new FilterQuerySchemaBuilder<User>()
  .addField({ field: "id", type: "number" })
  .addField({ field: "name", type: "string" })
  .addField({ field: "age", type: "number" })
  .addField({ field: "isActive", type: "boolean" })
  .addField({ field: "roles", type: "string", array: true })
  .build();

// Validate filter queries
const result = schema.safeParse({
  name: "John",
  age: { $gte: 18 },
});

if (result.success) {
  // Use result.data as FilterQuery<User>
}
```

### With Custom Limits

```typescript
const schema = new FilterQuerySchemaBuilder<User>({
  maxDepth: 3,
  maxConditions: 10,
  maxOrBranches: 3,
  maxArrayLength: 50,
})
  .addField({ field: "id", type: "number" })
  .addField({ field: "name", type: "string" })
  .build();
```

### Field Replacement

You can use the `replacement` option to transform field names in the output query.

#### String Path Replacement

Map a flat field name to a nested property path:

```typescript
interface Post {
  id: number;
  title: string;
  author: {
    name: string;
    age: number;
  };
}

const schema = new FilterQuerySchemaBuilder<Post>()
  .addField({ field: "id", type: "number" })
  .addField({ field: "title", type: "string" })
  .addField({ field: "authorName", type: "string", replacement: "author.name" })
  .addField({ field: "authorAge", type: "number", replacement: "author.age" })
  .build();

// Input: { authorName: "John", authorAge: { $gte: 18 } }
// Output: { author: { name: "John", age: { $gte: 18 } } }
```

#### Callback Replacement

Use a callback function for custom query transformation:

```typescript
interface Article {
  id: number;
  title: string;
  content: string;
}

const schema = new FilterQuerySchemaBuilder<Article>()
  .addField({ field: "id", type: "number" })
  .addField({
    field: "keyword",
    type: "string",
    replacement: ({ operator, value }) => ({
      $or: [
        { title: { [operator]: value } },
        { content: { [operator]: value } },
      ],
    }),
  })
  .build();

// Input: { keyword: "search" }
// Output: { $or: [{ title: "search" }, { content: "search" }] }

// Input: { keyword: { $ne: "excluded" } }
// Output: { $or: [{ title: { $ne: "excluded" } }, { content: { $ne: "excluded" } }] }
```

The callback receives an object with:

- `field`: The original field name
- `operator`: The operator being used (`$eq`, `$ne`, `$in`, `$fulltext`, etc.)
- `value` narrows with `operator`. For a string field, `$in` and `$nin` receive `(string | null)[]`, while `$contains` and `$overlap` receive `string[]`. Use `value.map(item => item?.trim() ?? null)` to trim nullable members.

Return an `ObjectQuery<Entity>` from each callback. Wrap primary keys in `{ id }` and groups in `{ $or: [...] }` or `{ $and: [...] }`. The callback runs once per comparison. `$between` produces `$gte` and `$lte` calls. `$prefix` produces an escaped `$like` pattern.

Overlapping predicates from aliases, direct fields, full-text mappings and callbacks are preserved under `$and`. Sibling paths such as `author.name` and `author.age` share one nested object.

### Operator Value Transformations

Use `operatorTransforms` to normalize explicit comparison operands during schema
parsing, before field mapping or replacement callbacks:

```typescript
const schema = new FilterQuerySchemaBuilder<User>({
  operatorTransforms: {
    $eq: (value) => (typeof value === "string" ? value.trim() : value),
    $in: (values) =>
      values.map((value) => (typeof value === "string" ? value.trim() : value)),
  },
})
  .addField({ field: "name", type: "string" })
  .build();

schema.parse({ name: { $in: [" Alice ", " Bob ", null] } });
// Output: { name: { $in: ["Alice", "Bob", null] } }
```

Every comparison operator is configurable. `OperatorTransforms` and
`OperatorValueMap` are exported for typed configuration:

| Operators                    | Callback operand                          |
| ---------------------------- | ----------------------------------------- |
| `$eq`, `$ne`                 | Scalar value or `null`                    |
| `$lt`, `$gt`, `$lte`, `$gte` | Number, date or datetime value                      |
| `$between`                   | A two-value range tuple                   |
| `$in`, `$nin`                | Entire array, including nullable elements |
| `$contains`, `$overlap`      | Entire array of non-null scalar values    |
| `$fulltext`, `$prefix`       | String                                    |

Global callbacks apply to all fields that enable the operator. Their scalar
types are unions: narrow by type when an operator applies to multiple field
types. Calendar dates stay as strings. Relative offsets reach hooks as strings.

Both input and output must satisfy the original field's operand schema,
including type, range tuple size, and array length limits. Hooks do not enable
unsupported operators. Missing or `undefined` operands are skipped; explicit
`null` is passed to hooks for operators that allow it.

Hooks also run inside `$and`, `$or`, and `$not`. Direct field assignments such as
`{ name: " Alice " }` keep their original values; use an explicit `$eq` to invoke
that hook. `$between` is transformed before expansion to `$gte`/`$lte`, and
`$prefix` before escaping and conversion to `$like`. Generated operators and
query fragments returned by replacement callbacks are not transformed again.

Use pure synchronous callbacks: they may run before other conditions in the
filter finish validation. Operators without a configured hook keep their
existing behavior.

#### Full-text Tokenization

Configure `operatorTransforms.$fulltext` to normalize full-text strings during
schema parsing. For example, use the same multilingual tokenizer as the indexed
column:

```typescript
const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

const schema = new FilterQuerySchemaBuilder<Article>({
  operatorTransforms: {
    $fulltext: (value) =>
      Array.from(segmenter.segment(value))
        .filter(({ isWordLike }) => isWordLike)
        .map(({ segment }) => segment.toLowerCase())
        .join(" "),
  },
})
  .addField({ field: "title", type: "string", fulltext: "content" })
  .build();

schema.parse({ title: { $fulltext: "你好世界 HELLO!" } });
// Output: { content: { $fulltext: "你好 世界 hello" } }
```

Each field must still enable `fulltext`. The callback receives and returns a
string; an empty result stays an empty `$fulltext` condition rather than removing
the constraint. Match the indexed column's tokenization when choosing the
transform. The library does not include a tokenizer or add dependencies for
these hooks.

## Supported Operators

### Equality Operators (all types)

| Operator | Description  | Example                       |
| -------- | ------------ | ----------------------------- |
| `$eq`    | Equal        | `{ age: { $eq: 25 } }`        |
| `$ne`    | Not equal    | `{ age: { $ne: 25 } }`        |
| `$in`    | In array     | `{ id: { $in: [1, 2, 3] } }`  |
| `$nin`   | Not in array | `{ id: { $nin: [1, 2, 3] } }` |

### Comparison Operators (number, date, datetime only)

| Operator   | Description                                 | Example                                                               |
| ---------- | ------------------------------------------- | --------------------------------------------------------------------- |
| `$gt`      | Greater than                                | `{ age: { $gt: 18 } }`                                                |
| `$gte`     | Greater than or equal                       | `{ age: { $gte: 18 } }`                                               |
| `$lt`      | Less than                                   | `{ age: { $lt: 65 } }`                                                |
| `$lte`     | Less than or equal                          | `{ age: { $lte: 65 } }`                                               |
| `$between` | Inclusive range, converted to `$gte`/`$lte` | `{ age: { $between: [18, 65] } }` → `{ age: { $gte: 18, $lte: 65 } }` |

`$between` accepts exactly two values and is only available for number, date and datetime fields. It cannot be combined with `$gt`, `$gte`, `$lt`, or `$lte` on the same field.

### Date Values

Use `type: "date"` for calendar dates. It accepts valid `YYYY-MM-DD` strings and preserves them without time zone conversion. Relative days, weeks, months and years are accepted as strings. Timestamps, sub-day offsets and JavaScript `Date` objects are rejected.

When migrating from v1, change timestamp fields from `type: "date"` to `type: "datetime"` to retain the previous behavior.

```typescript
const schema = new FilterQuerySchemaBuilder<{ dueDate: string; createdAt: Date }>()
  .addField({ field: "dueDate", type: "date" })
  .addField({ field: "createdAt", type: "datetime" })
  .build();

schema.parse({ dueDate: { $lt: "2028-03-01" } });
// Output: { dueDate: { $lt: "2028-03-01" } }
```

Datetime fields accept `Date` objects, ISO date strings, ISO datetime strings, and relative date offsets. Relative offsets stay as strings through validation, operator transforms and field replacements.

```typescript
schema.parse({ createdAt: { $gte: "-7d" } });
// Output: { createdAt: { $gte: "-7d" } }

schema.parse({ createdAt: { $between: ["-1w", "1M"] } });
// Output: { createdAt: { $gte: "-1w", $lte: "1M" } }
```

**Migration from 2.0** — Resolve relative strings before executing the query. Use `parseRelativeDate("-7d", "date")` to read `{ amount: -7, unit: "d" }` without consulting the clock. The helper returns `undefined` for unsupported offsets.

Offsets have a maximum magnitude of 2,147,483,647. Executors must check their own calendar range. Relative date offsets use `[+|-]number + unit`. When the sign is omitted, the offset is added to the current time. Supported units are `s`, `m`, `h`, `d`, `w`, `M`, and `y`; `m` means minute and `M` means month. Long and plural units, quarter units, and millisecond units are not supported.

### Array Operators

Only `string`, `number` and `boolean` fields support `array: true`. TypeScript and `build()` reject this option on `date` and `datetime` fields. For scalar dates and timestamps, use `$in`, `$nin` or `$between` without declaring an array.

| Operator    | Description        | Example                                      |
| ----------- | ------------------ | -------------------------------------------- |
| `$contains` | Array contains all | `{ roles: { $contains: ["admin"] } }`        |
| `$overlap`  | Array overlaps     | `{ roles: { $overlap: ["admin", "user"] } }` |

### Logical Operators

| Operator | Description | Example                                                 |
| -------- | ----------- | ------------------------------------------------------- |
| `$and`   | Logical AND | `{ $and: [{ age: { $gte: 18 } }, { isActive: true }] }` |
| `$or`    | Logical OR  | `{ $or: [{ name: "John" }, { name: "Jane" }] }`         |
| `$not`   | Logical NOT | `{ $not: { isActive: false } }`                         |

## Configuration Options

| Option           | Type     | Default | Description                                                  |
| ---------------- | -------- | ------- | ------------------------------------------------------------ |
| `maxDepth`       | `number` | `5`     | Maximum nesting depth for filter queries                     |
| `maxConditions`  | `number` | `20`    | Maximum number of field conditions in a filter               |
| `maxOrBranches`  | `number` | `5`     | Maximum number of branches in `$or` operator                 |
| `maxArrayLength` | `number` | `100`   | Maximum array length for `$in`/`$nin`/`$contains`/`$overlap` |

## Field Options

```typescript
interface FieldOptions {
  field: string; // Field name
  type: "string" | "number" | "boolean" | "date" | "datetime";
  array?: boolean; // Enable $contains and $overlap for string, number or boolean fields
  fulltext?: boolean | string; // Enable $fulltext or map it to a field path
  prefix?: boolean; // Enable $prefix operator (string fields only)
  replacement?: string | ((args: ReplacementCallbackArgs) => ObjectQuery<Entity>);
}
```

### Fulltext Search

When a string field has `fulltext: true`, the `$fulltext` operator becomes available for that field:

```typescript
const schema = new FilterQuerySchemaBuilder<Article>()
  .addField({ field: "title", type: "string", fulltext: true })
  .addField({ field: "content", type: "string" }) // no fulltext
  .build();

// $fulltext is allowed for title
schema.parse({ title: { $fulltext: "search term" } });
// Output: { title: { $fulltext: "search term" } }

// $fulltext is NOT allowed for content (will fail validation)
schema.safeParse({ content: { $fulltext: "search" } }).success; // false

// Other operators still work normally
schema.parse({ title: { $eq: "exact match" } });
// Output: { title: { $eq: "exact match" } }
```

You can also point `$fulltext` at a dedicated full-text field while keeping
normal operators on the original field:

```typescript
interface Book {
  title: string;
  searchableTitle: string;
}

const schema = new FilterQuerySchemaBuilder<Book>()
  .addField({ field: "title", type: "string", fulltext: "searchableTitle" })
  .build();

schema.parse({ title: { $fulltext: "search term" } });
// Output: { searchableTitle: { $fulltext: "search term" } }

schema.parse({ title: { $eq: "exact title", $fulltext: "search term" } });
// Output: { title: { $eq: "exact title" }, searchableTitle: { $fulltext: "search term" } }
```

### Fulltext Search Operator

| Operator    | Description      | Example                                   |
| ----------- | ---------------- | ----------------------------------------- |
| `$fulltext` | Full-text search | `{ title: { $fulltext: "search term" } }` |

> Note: The `$fulltext` operator is only available for string fields with `fulltext: true` or a fulltext field path.

### Prefix Search

When a string field has `prefix: true`, the `$prefix` operator becomes available for that field. The `$prefix` operator is converted to `$like` with the value appended with `%`, and special characters (`%`, `_`, `\`) are automatically escaped:

```typescript
const schema = new FilterQuerySchemaBuilder<Article>()
  .addField({ field: "title", type: "string", prefix: true })
  .addField({ field: "content", type: "string" }) // no prefix
  .build();

// $prefix is allowed for title
schema.parse({ title: { $prefix: "Hello" } });
// Output: { title: { $like: "Hello%" } }

// Special characters are escaped
schema.parse({ title: { $prefix: "100%" } });
// Output: { title: { $like: "100\\%%" } }

// $prefix is NOT allowed for content (will fail validation)
schema.safeParse({ content: { $prefix: "Hello" } }).success; // false
```

### Prefix Search Operator

| Operator  | Description                        | Example                                                              |
| --------- | ---------------------------------- | -------------------------------------------------------------------- |
| `$prefix` | Prefix search (converted to $like) | `{ title: { $prefix: "Hello" } }` → `{ title: { $like: "Hello%" } }` |

> Note: The `$prefix` operator is only available for string fields with `prefix: true` option.

## Security

This library provides configurable limits to protect against malicious queries:

- **Depth limiting**: Prevents deeply nested queries that could cause stack overflow
- **Condition limiting**: Limits the number of conditions to prevent complex queries
- **Or branch limiting**: Limits `$or` branches to prevent exponential query complexity
- **Array length limiting**: Limits array sizes in `$in`, `$nin`, `$contains`, `$overlap`
- **Field whitelist**: Only allows explicitly registered fields

## Testing

Run `pnpm typecheck` to check callback signatures and `pnpm test` for Vitest examples and fast-check properties. Use `pnpm test:coverage` for V8 coverage and LCOV.

Run `pnpm test:mutation` to check which changes to the implementation the tests detect. Stryker reuses local results. Use `--force` for a fresh run and open `reports/mutation/mutation.html` to inspect survivors.

## License

MIT
