// JSON Schema derived from a zod schema (zod 3), so what is declared once in zod is also what an agent and the CLI read. Only
// the shapes this repository uses are known: any other throws when the schema is built, never at the first call. zod is a type
// here, erased at run time: whoever has a schema already loaded it.
import type { z } from 'zod'

type Json = Record<string, unknown>
interface Def { typeName: string; description?: string; [key: string]: unknown }

const defOf = (s: z.ZodTypeAny): Def => s._def as Def

/** The JSON Schema of a zod schema, with its `describe` when it has one. `type` is a plain string whenever there is one kind (the CLI reads `type`, `items.type`). */
export function jsonSchemaOf(schema: z.ZodTypeAny): Json {
  const { description } = defOf(schema)
  const out = shapeOf(schema)
  return description !== undefined ? { ...out, description } : out
}

function shapeOf(schema: z.ZodTypeAny): Json {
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
    case 'ZodUnknown': return {}
    case 'ZodEnum': return { type: 'string', enum: [...def.values as string[]] }
    case 'ZodLiteral': return { type: typeof def.value as string, enum: [def.value] }
    case 'ZodOptional': return jsonSchemaOf(def.innerType as z.ZodTypeAny)
    case 'ZodArray': {
      const min = (def.minLength as { value: number } | null)?.value
      return { type: 'array', items: jsonSchemaOf(def.type as z.ZodTypeAny), ...min ? { minItems: min } : {} }
    }
    case 'ZodRecord': return { type: 'object', additionalProperties: jsonSchemaOf(def.valueType as z.ZodTypeAny) }
    case 'ZodUnion': {
      const options = def.options as z.ZodTypeAny[]
      // One or a list of the same: the list is what is shown, so the CLI reads its JSON and the agent sees the fields.
      const list = options.find((o) => defOf(o).typeName === 'ZodArray')
      if (list) return jsonSchemaOf(list)
      // Scalars of several kinds, as a reference that is a text or a number (`12`).
      return { type: options.map((o) => jsonSchemaOf(o).type) }
    }
    case 'ZodObject': return objectShape(schema as z.AnyZodObject)
    default: throw new Error(`o esquema ${def.typeName} não tem tradução para JSON Schema; ensine src/core/json-schema.ts`)
  }
}

const isOptional = (s: z.ZodTypeAny): boolean => defOf(s).typeName === 'ZodOptional'

function objectShape(schema: z.AnyZodObject): Json {
  const properties: Json = {}
  const required: string[] = []
  for (const [key, value] of Object.entries(schema.shape as Record<string, z.ZodTypeAny>)) {
    properties[key] = jsonSchemaOf(value)
    if (!isOptional(value)) required.push(key)
  }
  return { type: 'object', properties, ...required.length > 0 ? { required } : {} }
}

/** The schema of an input whose texts live apart: `docs` says a sentence per argument, and must name arguments that exist. */
export function inputSchemaOf(schema: z.AnyZodObject, docs: Readonly<Record<string, string>>): Json {
  const out = objectShape(schema)
  const properties = out.properties as Record<string, Json>
  for (const [key, text] of Object.entries(docs)) {
    const prop = properties[key]
    if (!prop) throw new Error(`a descrição de "${key}" não tem argumento com esse nome (${Object.keys(properties).join(', ')})`)
    prop.description = text
  }
  return out
}
