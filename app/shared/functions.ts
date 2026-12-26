// The contract of tether's functions: what an agent finds, reads and runs through the lean MCP entry, wherever the code of
// each one lives (tetherd, the app's main process, its window). Read by the three sides, so it imports nothing from node,
// electron or zod: a function's input is declared in zod where its code is, and travels as JSON Schema.
//
// The app offers its functions over the pipe (src/daemon/protocol.ts carries these shapes):
//   app -> tetherd   request `functions-offer`   { host, functions }                 replaces the previous list of that host
//   tetherd -> app   event   `function-call`     { call, id, input }                 only to the connection that offered it
//   app -> tetherd   request `function-result`   { call, ok, output | code+message } once per call; with `pending`, twice
// A side that leaves stays known: its functions are found and running one answers `no-app`. It leaves when its connection
// closes, or when the app offers its list with `away` (the window closed, the app is still there). The input of a call was already validated against the schema the app offered.

/** Where the code of a function runs. */
export type FunctionHost = 'daemon' | 'main' | 'window'
/** The sides of the app: the ones that offer their functions over the pipe. */
export type AppFunctionHost = Exclude<FunctionHost, 'daemon'>
/**
 * What a function acts on: `desk`, the target it is given or, with none, what is on the person's screen; `house`, nothing of a
 * desk; `person`, what is hers to decide (who owns a pane). A being runs one of `desk` only on what is its own; one of `house`
 * exists only for a being that has the house, and one of `person` only for a being of total reach.
 */
export type FunctionScope = 'desk' | 'house' | 'person'

/** A JSON Schema, as it travels. It may use the shapes the validation of a call knows (src/daemon/functions/validate.ts). */
export type JsonSchema = Record<string, unknown>

export interface FunctionInfo {
  /** Dotted: `agents.read-screen`, `command.desk.go.3`, `setting.ui.deskLine` (FUNCTION_ID). Unique in the house. */
  id: string
  /** What the person reads (Portuguese). */
  title: string
  /** For the agent (English): WHEN to use it. The first sentence is the line a search shows. */
  description: string
  /** The input: always an object. */
  input: JsonSchema
  output: JsonSchema
  host: FunctionHost
  scope: FunctionScope
  /**
   * The input fields that name a thing somebody owns, and its kind: 'pane', 'desk' or one an extension taught to the reach of the
   * beings (src/daemon/door/reach.ts). A field holds an id or a list of them. For a being, one it does not reach does not exist.
   */
  targets?: Readonly<Record<string, string>>
  /**
   * Its input is a generic one: nobody declared what the fields hold, so none can be checked. A being runs one of scope `desk`
   * only without them.
   */
  undeclaredInput?: true
  /** The input or what it touches may hold a secret: no answer carries a value, neither an output nor an error. */
  secret?: true
  /**
   * What running it changes for the whole house, beyond the caller (English): "Stops it for every agent that uses it.". A
   * warning, never a block: a search marks the function, `describe` shows the text and tetherd logs each run.
   */
  houseEffect?: string
}

/** The first segment is lowercase and names the family; the others also take capitals, so a command id and a setting key fit whole after it. */
export const FUNCTION_ID = /^[a-z][a-z0-9-]*(\.[A-Za-z0-9-]+)+$/
export const isFunctionId = (id: unknown): id is string => typeof id === 'string' && FUNCTION_ID.test(id)

/** One field of an input that was refused. */
export interface FunctionFieldError {
  /** `note.needs[0].who`; empty for the input itself. */
  path: string
  /** What is wrong with it. */
  problem: string
  /** What is expected there. */
  expected: string
}

/** Codes given by the registry itself; a function answers with codes of its own too. */
export type FunctionErrorCode =
  | 'unknown-function' // no function by that id
  | 'invalid-input'    // refused before it ran: `fields` says each problem
  | 'no-app'           // its side of the app is not connected
  | 'app-gone'         // the app left with the call under way: it may or may not have been done
  | 'timeout'          // the app did not answer in time: it may or may not have been done
  | 'unknown-target'   // refused before it ran: what a field of `targets` names does not exist for this caller
  | 'undeclared-input' // refused before it ran: a field was given to a function that does not declare what it accepts
  | 'other-desk'       // refused before it ran: it acts on the desk on the screen, which is not the caller's
  | 'failed'           // the function failed without a code of its own

/** A picture beside an answer: `data` is base64. It goes to an agent as an image block of MCP, never inside the output. */
export interface AnswerImage { data: string; mimeType: string }

export type FunctionOutcome =
  | { ok: true; output: unknown; image?: AnswerImage }
  | { ok: false; code: FunctionErrorCode | (string & {}); message: string; fields?: FunctionFieldError[] }

// ---- the pipe --------------------------------------------------------------------------------

/** Body of `functions-offer`. Each function's `host` is the offer's. */
export interface FunctionsOffer {
  host: AppFunctionHost
  functions: FunctionInfo[]
  /** Nobody is there to run them now. An offer without it brings the side back. An empty list is another thing: a side with no functions. */
  away?: true
}

/** A function of an offer that was left out, and why; the others of the same offer stand. */
export interface FunctionRefused {
  id: string
  why: string
}

/** Body of the event `function-call`. */
export interface FunctionCall {
  /** Names this call in its `function-result`; never reused, by this tetherd or another. */
  call: string
  /**
   * On the way from main to the window, which names the calls again: the name tetherd knows it by. The window hands it back in
   * `call` of the requests the act makes, so that tetherd records them as the caller's. It proves who acts until the command
   * settles: until a `function-result` with no `pending`.
   */
  proof?: string
  /** The function to run. */
  id: string
  input: Record<string, unknown>
  /** It was allowed for acting on this desk, the one on the screen: when the window is not on it any more, the call is refused. */
  desk?: string
}

/** The refusal of a call that acts on the screen, for a caller that does not own what is there. */
export const otherDesk = (id: string): { ok: false; code: 'other-desk'; message: string } => (
  { ok: false, code: 'other-desk', message: `Nothing was run: ${id} acts on the desk on the person's screen, and that desk is not yours.` })

/**
 * Body of `function-result`. `pending`: the caller has its answer and the command goes on (a box is open on the screen); a second
 * result, with no `pending`, says it settled, done or failed, and nobody hears what it says. For a call that already had its
 * answer (deadline) only the settling counts.
 */
export type FunctionResult = { call: string; pending?: true } & (
  | { ok: true; output: unknown }
  | { ok: false; code: string; message: string })
