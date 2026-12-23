import { type FieldType } from "./field-type.js";

/**
 * Maps FieldType to its corresponding JavaScript value type.
 *
 * @typeParam Type - The field type to map
 *
 * @remarks
 * Type mapping:
 * - `"string"` maps to `string`
 * - `"number"` maps to `number`
 * - `"boolean"` maps to `boolean`
 * - `"date"` maps to `string`
 * - `"datetime"` preserves ISO strings and Date objects and keeps relative offsets as strings
 */
export type ValueType<Type extends FieldType> = Type extends "string" | "date"
  ? string
  : Type extends "number"
    ? number
    : Type extends "boolean"
      ? boolean
      : string | Date;
