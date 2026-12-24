// The JSON Schema of a verb's arguments, derived from the zod schemas in schema.ts (`ARGS`), so no argument is defined twice:
// the tool's inputSchema and the CLI's flags come from the same lines the arguments are read with. Only the shapes ARGS uses are
// known here (zod 3); a shape this file does not know throws when the verbs are built, never at the first call. What a
// property says to whoever reads it (`describe`) is text apart, keyed by the argument's name, and must name an argument that exists.
import type { z } from 'zod'

type Json = Record<string, unknown>
interface Def { typeName: string; [key: string]: unknown }

const defOf = (s: z.ZodTypeAny): Def => s._def as Def

/** The schema of one argument. `type` is a plain string whenever the CLI must tell its kind (it reads `type`, `items.type`). */
export function jsonSchemaOf(schema: z.ZodTypeAny): Json {
  const def = defOf(schema)
  switch (def.typeName) {
    case 'ZodString': return { type: 'string' }
    case 'ZodBoolean': return { type: 'boolean' }
    case 'ZodNumber': {
      const out: Json = { type: 'number' }
      for (const c of def.checks as { kind: string; value?: number }[]) {
        if (c.kind === 'int') out.type = 'integer'
        else if (c.kind === 'min') out.minimum = c.value
        else if (c.kind === 'max') out.maximum = c.value
      }
      return out
    }
    case 'ZodEnum': return { type: 'string', enum: [...def.values as string[]] }
    case 'ZodLiteral': return { type: typeof def.value as string, enum: [def.value] }
    case 'ZodOptional': return jsonSchemaOf(def.innerType as z.ZodTypeAny)
    case 'ZodArray': {
      const min = (def.minLength as { value: number } | null)?.value
      return { type: 'array', items: jsonSchemaOf(def.type as z.ZodTypeAny), ...min ? { minItems: min } : {} }
    }
    case 'ZodUnion': {
      const options = def.options as z.ZodTypeAny[]
      // One or a list of the same: the list is what is shown, so the CLI reads its JSON and the agent sees the fields.
      const list = options.find((o) => defOf(o).typeName === 'ZodArray')
      if (list) return jsonSchemaOf(list)
      // A reference to an issue: a text, or a number (`12`).
      const kinds = options.map((o) => jsonSchemaOf(o).type)
      return { type: kinds }
    }
    case 'ZodObject': return objectSchema(schema as z.AnyZodObject)
    default: throw new Error(`issues: o esquema de argumento ${def.typeName} não tem tradução para JSON Schema; ensine json-schema.ts`)
  }
}

const isOptional = (s: z.ZodTypeAny): boolean => defOf(s).typeName === 'ZodOptional'

function objectSchema(schema: z.AnyZodObject): Json {
  const properties: Json = {}
  const required: string[] = []
  for (const [key, value] of Object.entries(schema.shape as Record<string, z.ZodTypeAny>)) {
    properties[key] = jsonSchemaOf(value)
    if (!isOptional(value)) required.push(key)
  }
  return { type: 'object', properties, ...required.length > 0 ? { required } : {} }
}

/** The input of a verb: the arguments' schema with a sentence on each argument that has one. */
export function inputSchemaOf(schema: z.AnyZodObject, docs: Readonly<Record<string, string>>): Json {
  const out = objectSchema(schema)
  const properties = out.properties as Record<string, Json>
  for (const [key, text] of Object.entries(docs)) {
    const prop = properties[key]
    if (!prop) throw new Error(`issues: a descrição de "${key}" não tem argumento com esse nome (${Object.keys(properties).join(', ')})`)
    prop.description = text
  }
  return out
}
