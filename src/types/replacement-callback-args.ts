import type { FieldType } from "./field-type.js";
import type { ValueType } from "./value-type.js";

type Comparison<Value, IsArray extends boolean> =
  | { operator: "$eq" | "$ne"; value: Value | null }
  | { operator: "$in" | "$nin"; value: (Value | null)[] }
  | (true extends IsArray
      ? { operator: "$contains" | "$overlap"; value: Value[] }
      : never)
  | {
      operator: "$lt" | "$gt" | "$lte" | "$gte" | "$fulltext" | "$like";
      value: Value;
    };

/**
 * A validated comparison passed to a replacement callback.
 * Narrow on `operator` to determine the shape and nullability of `value`.
 * `$between` expands to two bounds and `$prefix` becomes an escaped `$like` pattern.
 *
 * @typeParam Type - The field's data type.
 * @typeParam IsArray - Whether the field supports array operators.
 * @typeParam Extra - Additional scalar operands supplied by an adapter.
 */
export type ReplacementCallbackArgs<
  Type extends FieldType = FieldType,
  IsArray extends boolean = boolean,
  Extra = never,
> = { field: string } & Comparison<ValueType<Type> | Extra, IsArray>;
