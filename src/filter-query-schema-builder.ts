import type { FilterQuery, ObjectQuery } from "@mikro-orm/core";
import { z } from "zod";

import type { FilterOptions } from "./interfaces/index.js";
import {
  FieldOptions,
  FieldType,
  Operator,
  ReplacementCallbackArgs,
} from "./types/index.js";
import { setNestedValue } from "./utils/index.js";

type CallbackOperator = ReplacementCallbackArgs["operator"];
type Replacement<Entity extends object> = (args: {
  field: string;
  operator: CallbackOperator;
  value: unknown;
}) => ObjectQuery<Entity>;

/**
 * Escapes special characters for LIKE pattern matching.
 * @internal
 */
function escapeLikePattern(value: string): string {
  return value.replace(/[%_\\]/g, "\\$&");
}

/**
 * Reads a validated offset without choosing a clock, timezone or database.
 * Calendar dates only support days, weeks, months and years.
 */
export function parseRelativeDate(value: string, type: "date" | "datetime") {
  const match = /^\s*([+-]?\d+)\s*([smhdwMy])\s*$/.exec(value);
  if (!match) return;
  const amount = Number(match[1]);
  const unit = match[2] as "s" | "m" | "h" | "d" | "w" | "M" | "y";
  if (
    Math.abs(amount) > 2_147_483_647 ||
    (type === "date" && "smh".includes(unit))
  )
    return;
  return { amount, unit };
}

/**
 * Creates a Zod schema for a specific field type.
 * @internal
 */
function getValueSchema(type: FieldType): z.ZodTypeAny {
  switch (type) {
    case "string":
      return z.string();
    case "number":
      return z.number();
    case "boolean":
      return z.boolean();
    case "date":
    case "datetime": {
      const relative = z
        .string()
        .refine(
          (value) => !!parseRelativeDate(value, type),
          "Invalid relative date",
        );
      return type === "date"
        ? z.union([z.iso.date(), relative])
        : z.union([
            z.iso.datetime({ offset: true, local: true }),
            z.iso.date(),
            z.date(),
            relative,
          ]);
    }
  }
}

function supportsRange(type: FieldType): boolean {
  return type === "number" || type === "date" || type === "datetime";
}

/**
 * Creates a typed comparison schema with all applicable operators for the given type.
 * @internal
 */
function createTypedComparisonSchema(
  type: FieldType,
  maxArrayLength: number,
  options?: {
    array?: boolean;
    fulltext?: boolean | string;
    prefix?: boolean;
    operatorTransforms?: FilterOptions["operatorTransforms"];
  },
): z.ZodTypeAny {
  const valueSchema = getValueSchema(type);
  const valueWithNull = z.union([valueSchema, z.null()]);
  const rangeOperators = ["$gt", "$gte", "$lt", "$lte"];

  const comparisonFields: Partial<Record<Operator, z.ZodTypeAny>> = {
    $eq: valueWithNull,
    $ne: valueWithNull,
  };

  if (supportsRange(type)) {
    comparisonFields.$gt = valueSchema;
    comparisonFields.$gte = valueSchema;
    comparisonFields.$lt = valueSchema;
    comparisonFields.$lte = valueSchema;
    comparisonFields.$between = z.tuple([valueSchema, valueSchema]);
  }

  // $in and $nin apply to all types
  comparisonFields.$in = z.array(valueWithNull).max(maxArrayLength);
  comparisonFields.$nin = z.array(valueWithNull).max(maxArrayLength);

  // Array field specific operators
  if (options?.array) {
    comparisonFields.$contains = z.array(valueSchema).max(maxArrayLength);
    comparisonFields.$overlap = z.array(valueSchema).max(maxArrayLength);
  }

  // Fulltext search operator (only for string fields)
  if (options?.fulltext) {
    comparisonFields.$fulltext = valueSchema;
  }

  // Prefix search operator (only for string fields)
  if (options?.prefix) {
    comparisonFields.$prefix = valueSchema;
  }

  for (const operator of Object.keys(comparisonFields) as Operator[]) {
    const operandSchema = comparisonFields[operator]!;
    const transform = options?.operatorTransforms?.[operator] as
      | ((value: unknown) => unknown)
      | undefined;
    comparisonFields[operator] = (
      transform
        ? operandSchema
            .transform((value) => transform(value))
            .pipe(operandSchema)
        : operandSchema
    ).optional();
  }

  const comparisonObjectSchema = z
    .object(comparisonFields)
    .strict()
    .superRefine((obj, ctx) => {
      if (
        "$between" in obj &&
        rangeOperators.some((operator) => operator in obj)
      ) {
        ctx.addIssue({
          code: "custom",
          message: "$between cannot be combined with range operators",
          path: ["$between"],
        });
      }
    });

  // Zod would otherwise parse a Date instance as an empty operator object.
  return z.union([
    valueSchema,
    z.null(),
    z.preprocess(
      (value) => (value instanceof Date ? undefined : value),
      comparisonObjectSchema,
    ),
  ]);
}

/**
 * A builder class for creating Zod schemas that validate and parse MikroORM filter queries.
 *
 * @typeParam Entity - The entity type being filtered
 *
 * @remarks
 * This builder provides a fluent API to define which fields are allowed in filter queries,
 * what types they accept, and how they should be transformed. It generates a Zod schema
 * that validates input and optionally transforms field names to nested object paths.
 *
 * @example
 * Basic usage:
 * ```typescript
 * interface User {
 *   id: number;
 *   name: string;
 *   age: number;
 * }
 *
 * const schema = new FilterQuerySchemaBuilder<User>()
 *   .addField({ field: "id", type: "number" })
 *   .addField({ field: "name", type: "string" })
 *   .addField({ field: "age", type: "number" })
 *   .build();
 *
 * const result = schema.parse({ name: "John", age: { $gte: 18 } });
 * ```
 *
 * @example
 * With field replacement:
 * ```typescript
 * const schema = new FilterQuerySchemaBuilder<Post>()
 *   .addField({ field: "authorName", type: "string", replacement: "author.name" })
 *   .build();
 *
 * // Input: { authorName: "John" }
 * // Output: { author: { name: "John" } }
 * ```
 */
export class FilterQuerySchemaBuilder<Entity extends object> {
  private readonly options: FilterOptions;

  private readonly fieldOptionsMap = new Map<
    string,
    FieldOptions<Entity, FieldType, string>
  >();

  /**
   * Creates a new FilterQuerySchemaBuilder instance.
   *
   * @param options - Optional validation limits and operator value transforms
   */
  constructor(options?: Partial<FilterOptions>) {
    this.options = {
      maxDepth: 5,
      maxConditions: 20,
      maxOrBranches: 5,
      maxArrayLength: 100,
      ...(options ?? {}),
    };
  }

  /**
   * Adds a field definition to the schema builder.
   *
   * @typeParam Type - The field's data type
   * @typeParam Field - The dot-notation path for replacement fields
   * @typeParam IsArray - Whether the field supports array operators.
   * @param options - The field configuration options
   * @returns The builder instance for method chaining
   *
   * @example
   * ```typescript
   * builder
   *   .addField({ field: "name", type: "string" })
   *   .addField({ field: "age", type: "number" })
   *   .addField({ field: "roles", type: "string", array: true });
   * ```
   */
  addField<
    Type extends FieldType = never,
    Field extends string = never,
    IsArray extends boolean = false,
  >(options: FieldOptions<Entity, Type, Field, IsArray>): this {
    this.fieldOptionsMap.set(
      options.field,
      options as unknown as FieldOptions<Entity, FieldType, string>,
    );
    return this;
  }

  /**
   * Builds and returns the Zod schema for validating filter queries.
   *
   * @throws When a date or datetime field declares an array.
   * @returns A Zod schema that validates and optionally transforms filter queries
   *
   * @remarks
   * The returned schema:
   * - Validates field types and operators based on field definitions
   * - Enforces configured limits (depth, conditions, array length, etc.)
   * - Transforms field names using replacement configurations
   * - Supports `$and`, `$or`, and `$not` logical operators
   *
   * @example
   * ```typescript
   * const schema = builder.build();
   *
   * // Validate and parse
   * const result = schema.parse({ name: "John" });
   *
   * // Safe parse with error handling
   * const { success, data, error } = schema.safeParse(input);
   * ```
   */
  build(): z.ZodType<FilterQuery<Entity>> {
    const { maxDepth, maxConditions, maxOrBranches, maxArrayLength } =
      this.options;

    const fieldOptions = [...this.fieldOptionsMap.values()];

    // Build string replacement map
    const stringReplacementMap = new Map<string, string>();
    // Build callback replacement map
    const callbackReplacementMap = new Map<string, Replacement<Entity>>();
    const fulltextReplacementMap = new Map<string, string>();

    for (const field of fieldOptions) {
      const replacement =
        "replacement" in field ? field.replacement : undefined;
      if (typeof replacement === "string") {
        stringReplacementMap.set(field.field, replacement);
      } else if (typeof replacement === "function") {
        callbackReplacementMap.set(
          field.field,
          replacement as Replacement<Entity>,
        );
      }

      if ("fulltext" in field && typeof field.fulltext === "string") {
        fulltextReplacementMap.set(field.field, field.fulltext);
      }
    }

    // Build prefix field set
    const prefixFieldSet = new Set<string>();
    for (const field of fieldOptions) {
      if ("prefix" in field && field.prefix) {
        prefixFieldSet.add(field.field);
      }
    }

    // Build between field set
    const betweenFieldSet = new Set<string>();
    for (const field of fieldOptions) {
      if (supportsRange(field.type)) {
        betweenFieldSet.add(field.field);
      }
    }

    const hasTransforms =
      stringReplacementMap.size > 0 ||
      callbackReplacementMap.size > 0 ||
      fulltextReplacementMap.size > 0 ||
      prefixFieldSet.size > 0 ||
      betweenFieldSet.size > 0;

    // Parse field value to extract operator and value pairs
    const parseFieldValue = (
      fieldValue: unknown,
    ): Array<{ operator: CallbackOperator; value: unknown }> => {
      if (
        fieldValue === null ||
        typeof fieldValue !== "object" ||
        fieldValue instanceof Date
      ) {
        // Direct assignment is equivalent to $eq
        return [{ operator: "$eq", value: fieldValue }];
      }

      // The strict input schema already checked the operators. Expansion may
      // introduce output-only operators such as $like.
      return Object.entries(fieldValue).map(([operator, value]) => ({
        operator: operator as CallbackOperator,
        value,
      }));
    };

    // Transform $prefix operator to $like with escaped value and % suffix
    const transformPrefixOperator = (fieldValue: unknown): unknown => {
      if (fieldValue === null || typeof fieldValue !== "object") {
        return fieldValue;
      }

      const obj = fieldValue as Record<string, unknown>;
      if (!("$prefix" in obj)) {
        return fieldValue;
      }

      const result: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(obj)) {
        if (key === "$prefix" && typeof value === "string") {
          result["$like"] = escapeLikePattern(value) + "%";
        } else {
          result[key] = value;
        }
      }
      return result;
    };

    // Transform $between operator to $gte and $lte
    const transformBetweenOperator = (fieldValue: unknown): unknown => {
      if (fieldValue === null || typeof fieldValue !== "object") {
        return fieldValue;
      }

      const obj = fieldValue as Record<string, unknown>;
      if (!("$between" in obj)) {
        return fieldValue;
      }

      const result: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(obj)) {
        if (key === "$between" && Array.isArray(value) && value.length === 2) {
          const [from, to] = value;
          result.$gte = from;
          result.$lte = to;
        } else {
          result[key] = value;
        }
      }
      return result;
    };

    const splitFulltextOperator = (
      fieldValue: unknown,
    ): {
      fulltextValue?: unknown;
      hasFulltextValue: boolean;
      remainingValue?: unknown;
      hasRemainingValue: boolean;
    } => {
      if (
        fieldValue === null ||
        typeof fieldValue !== "object" ||
        !("$fulltext" in fieldValue)
      ) {
        return {
          remainingValue: fieldValue,
          hasRemainingValue: true,
          hasFulltextValue: false,
        };
      }

      const { $fulltext: fulltextValue, ...remainingValue } =
        fieldValue as Record<string, unknown>;

      return {
        fulltextValue,
        hasFulltextValue: true,
        remainingValue,
        hasRemainingValue: Object.keys(remainingValue).length > 0,
      };
    };

    // Recursively apply field name replacements
    const applyReplacements = (
      obj: Record<string, unknown>,
    ): Record<string, unknown> => {
      const result: Record<string, unknown> = {};

      const callbacks: ObjectQuery<Entity>[] = [];
      const conflicts: object[] = [];
      const paths: string[] = [];
      const addPath = (path: string, value: unknown) => {
        // Sibling paths share a nested object. A leaf and its descendants cannot.
        if (
          paths.some(
            (other) =>
              other === path ||
              other.startsWith(path + ".") ||
              path.startsWith(other + "."),
          )
        ) {
          const clause = {};
          setNestedValue(clause, path, value);
          conflicts.push(clause);
        } else {
          setNestedValue(result, path, value);
          paths.push(path);
        }
      };

      for (const [key, value] of Object.entries(obj)) {
        if (key === "$and" && Array.isArray(value)) {
          result[key] = value.map((item) =>
            applyReplacements(item as Record<string, unknown>),
          );
        } else if (key === "$or" && Array.isArray(value)) {
          result[key] = value.map((item) =>
            applyReplacements(item as Record<string, unknown>),
          );
        } else if (
          key === "$not" &&
          typeof value === "object" &&
          value !== null
        ) {
          result[key] = applyReplacements(value as Record<string, unknown>);
        } else {
          // For field conditions, check if replacement is needed
          const stringReplacement = stringReplacementMap.get(key);
          const callbackReplacement = callbackReplacementMap.get(key);
          const fulltextReplacement = fulltextReplacementMap.get(key);
          const isPrefixField = prefixFieldSet.has(key);
          const isBetweenField = betweenFieldSet.has(key);

          // Transform field-specific syntactic operators before replacement.
          const betweenTransformedValue = isBetweenField
            ? transformBetweenOperator(value)
            : value;
          const transformedValue = isPrefixField
            ? transformPrefixOperator(betweenTransformedValue)
            : betweenTransformedValue;
          const {
            fulltextValue,
            hasFulltextValue,
            remainingValue,
            hasRemainingValue,
          } =
            typeof fulltextReplacement === "string"
              ? splitFulltextOperator(transformedValue)
              : {
                  remainingValue: transformedValue,
                  hasRemainingValue: true,
                  hasFulltextValue: false,
                };

          if (hasFulltextValue && typeof fulltextReplacement === "string") {
            addPath(fulltextReplacement, {
              $fulltext: fulltextValue,
            });
          }

          if (!hasRemainingValue) {
            continue;
          }

          if (callbackReplacement) {
            // Apply callback replacement
            const parsed = parseFieldValue(remainingValue);
            for (const { operator, value: parsedValue } of parsed) {
              const replacement = callbackReplacement({
                field: key,
                operator,
                value: parsedValue,
              });
              if (
                replacement === null ||
                typeof replacement !== "object" ||
                Array.isArray(replacement)
              ) {
                throw new TypeError(
                  `Replacement for "${key}" must return an object predicate`,
                );
              }
              callbacks.push(replacement);
            }
          } else {
            addPath(stringReplacement ?? key, remainingValue);
          }
        }
      }

      // Apply callbacks last so direct fields cannot overwrite their results.
      // Keep colliding predicates intact, including logical groups and raw keys.
      for (const clause of callbacks) {
        if (
          Reflect.ownKeys(clause).some((key) =>
            Object.prototype.hasOwnProperty.call(result, key),
          )
        ) {
          conflicts.push(clause);
        } else {
          Object.assign(result, clause);
        }
      }
      return conflicts.length ? { $and: [result, ...conflicts] } : result;
    };

    // Dynamically build field schemas, each field uses its declared type
    const fieldSchemas: Record<string, z.ZodOptional<z.ZodTypeAny>> = {};
    for (const field of fieldOptions) {
      const { field: name, type } = field;
      if ((type === "date" || type === "datetime") && field.array) {
        throw new TypeError(
          `Field "${name}" of type "${type}" must be scalar. Remove array: true.`,
        );
      }
      const fieldComparisonSchema = createTypedComparisonSchema(
        type,
        maxArrayLength,
        {
          array: field.array,
          fulltext: "fulltext" in field ? field.fulltext : undefined,
          prefix: "prefix" in field ? field.prefix : undefined,
          operatorTransforms: this.options.operatorTransforms,
        },
      );
      fieldSchemas[name] = fieldComparisonSchema.optional();
    }

    const createFilterSchema = (
      currentDepth: number,
    ): z.ZodType<FilterQuery<Entity>> => {
      if (currentDepth >= maxDepth) {
        // At max depth, only allow simple field conditions, no nesting
        return z
          .object(fieldSchemas)
          .strict()
          .refine((obj) => Object.keys(obj).length <= maxConditions, {
            message: `Filter cannot have more than ${maxConditions} conditions`,
          }) as unknown as z.ZodType<FilterQuery<Entity>>;
      }

      return z.lazy(() => {
        const nestedSchema = createFilterSchema(currentDepth + 1);

        return z
          .object({
            $and: z.array(nestedSchema).optional(),
            $or: z
              .array(nestedSchema)
              .max(maxOrBranches, {
                message: `$or cannot have more than ${maxOrBranches} branches`,
              })
              .optional(),
            $not: nestedSchema.optional(),
            ...fieldSchemas,
          })
          .strict()
          .refine(
            (obj) => {
              const fieldKeys = Object.keys(obj).filter(
                (k) => !["$and", "$or", "$not"].includes(k),
              );
              return fieldKeys.length <= maxConditions;
            },
            {
              message: `Filter cannot have more than ${maxConditions} field conditions`,
            },
          ) as unknown as z.ZodType<FilterQuery<Entity>>;
      }) as unknown as z.ZodType<FilterQuery<Entity>>;
    };

    // Add transform if there are any replacements or fulltext fields
    if (hasTransforms) {
      return createFilterSchema(0).transform((obj) =>
        applyReplacements(obj as Record<string, unknown>),
      ) as unknown as z.ZodType<FilterQuery<Entity>>;
    }

    return createFilterSchema(0);
  }
}
