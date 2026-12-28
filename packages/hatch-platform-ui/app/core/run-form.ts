/**
 * The form of a task's input, made from its JSON Schema: a field for each
 * property of a flat object, the whole input as JSON for anything else. The
 * instance checks what is sent; here only what would get lost on the way is.
 */

export type JsonSchema = {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  enum?: unknown[];
  default?: unknown;
  description?: string;
  title?: string;
  minimum?: number;
  maximum?: number;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  /** Placeholder text (task input option). */
  'x-hatch-placeholder'?: string;
  /** A string of several lines (task input option). */
  'x-hatch-multiline'?: boolean;
  /** Labels for `enum` members, in the same order (task input option). */
  'x-hatch-enum-titles'?: string[];
  /** Property order of an object schema (stored schemas lose key order). */
  'x-hatch-order'?: string[];
};

export type RunField = {
  key: string;
  /** What to call it: its title, else its key. */
  label: string;
  schema: JsonSchema;
  required: boolean;
  kind: 'string' | 'number' | 'boolean' | 'enum' | 'json';
};

/** What the fields hold, by key: a string as it is written (`json` too, and
 * an `enum` member as `String` writes it), a number, or a boolean. */
export type RunValues = Readonly<Record<string, unknown>>;

/** Why there is nothing to send. `field`: the key of the one it is about;
 * without it, the input written as JSON. */
export type RunFormError = {
  kind: 'required' | 'invalidJson' | 'noObject';
  field?: string;
};

export type RunInput =
  | { input: Record<string, unknown> }
  | { error: RunFormError };

/**
 * A union (`anyOf`/`oneOf`, as `.nullable()` and simple unions are written)
 * as the member that drives the input: the first that is not `null`, with
 * what the parent says about it. Without this, a nullable field has no `type`
 * and would be written as JSON.
 */
function effectiveSchema(schema: JsonSchema): JsonSchema {
  const union = schema.anyOf ?? schema.oneOf;
  if (!Array.isArray(union) || union.length === 0) return schema;
  const member =
    union.find((one) => one && one.type !== 'null') ?? union[0] ?? {};
  const declared = 'default' in schema ? schema : member;
  return {
    ...member,
    // Only where one is declared: `default: undefined` would count as one.
    ...('default' in declared ? { default: declared.default } : {}),
    title: schema.title ?? member.title,
    description: schema.description ?? member.description,
    enum: schema.enum ?? member.enum,
    'x-hatch-placeholder':
      schema['x-hatch-placeholder'] ?? member['x-hatch-placeholder'],
    'x-hatch-multiline':
      schema['x-hatch-multiline'] ?? member['x-hatch-multiline'],
    'x-hatch-enum-titles':
      schema['x-hatch-enum-titles'] ?? member['x-hatch-enum-titles'],
  };
}

const typeOf = ({ type }: JsonSchema): string | undefined =>
  Array.isArray(type) ? (type.find((one) => one !== 'null') ?? type[0]) : type;

function kindOf(schema: JsonSchema): RunField['kind'] {
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return 'enum';
  switch (typeOf(schema)) {
    case 'string':
      return 'string';
    case 'number':
    case 'integer':
      return 'number';
    case 'boolean':
      return 'boolean';
    default:
      return 'json';
  }
}

/** The fields of an object schema; `null` for any other, which is written as
 * JSON. */
export function runFields(schema: JsonSchema | null): RunField[] | null {
  if (!schema || typeOf(schema) !== 'object' || !schema.properties) return null;
  const required = new Set(schema.required ?? []);
  const order = schema['x-hatch-order'] ?? [];
  const rank = (key: string) => {
    const index = order.indexOf(key);
    return index === -1 ? order.length : index;
  };
  return Object.entries(schema.properties)
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([key, property]) => {
      const effective = effectiveSchema(property);
      return {
        key,
        label: effective.title ?? key,
        schema: effective,
        required: required.has(key),
        kind: kindOf(effective),
      };
    });
}

/** What the fields hold before the user changes one. */
export function firstValues(fields: readonly RunField[]): RunValues {
  return Object.fromEntries(
    fields.map(({ key, schema, kind, required }) => [
      key,
      'default' in schema
        ? schema.default
        : // An optional one that was not touched is left out, so that the
          // task's own default counts.
          kind === 'boolean'
          ? required
            ? false
            : undefined
          : '',
    ]),
  );
}

/** What a field shows as text; `''` for a default the instance fills in
 * itself (an object or a list). */
export const textOf = (value: unknown): string =>
  typeof value === 'string' ? value : '';

/** The choices of an `enum` field. */
export const choicesOf = ({
  schema,
}: RunField): { value: string; label: string }[] =>
  (schema.enum ?? []).map((member, index) => ({
    value: String(member),
    label: schema['x-hatch-enum-titles']?.[index] ?? String(member),
  }));

/** The input to send. `edited`: the fields the user changed. */
export function runInput(
  fields: readonly RunField[],
  values: RunValues,
  edited: ReadonlySet<string>,
): RunInput {
  // The instance says what else is wrong with the input: an empty text is a
  // value too. JSON that is missing would only be left out.
  for (const { key, kind, required } of fields) {
    const value = values[key];
    if (
      required &&
      kind === 'json' &&
      typeof value === 'string' &&
      !value.trim()
    )
      return { error: { kind: 'required', field: key } };
  }
  const input: Record<string, unknown> = {};
  for (const { key, kind, required, schema } of fields) {
    const value = values[key];
    if (kind === 'json') {
      if (typeof value !== 'string' || !value.trim()) continue;
      try {
        input[key] = JSON.parse(value);
      } catch {
        return { error: { kind: 'invalidJson', field: key } };
      }
      continue;
    }
    // Left out, the task's own default counts. A text the user emptied is
    // sent as they left it.
    if (
      !required &&
      (value === undefined ||
        (value === '' && !(kind === 'string' && edited.has(key))))
    )
      continue;
    // A choice is held as text: the member itself may be a number.
    input[key] =
      kind === 'enum'
        ? (schema.enum?.find((member) => String(member) === String(value)) ??
          value)
        : value;
  }
  return { input };
}

/** The input written as JSON; nothing written is an empty one. */
export function rawInput(written: string): RunInput {
  let input: unknown = {};
  try {
    if (written.trim()) input = JSON.parse(written);
  } catch {
    return { error: { kind: 'invalidJson' } };
  }
  return typeof input === 'object' && input !== null && !Array.isArray(input)
    ? { input: input as Record<string, unknown> }
    : { error: { kind: 'noObject' } };
}
