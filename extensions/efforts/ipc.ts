// The efforts extension's channel between its renderer and main sides (the bus `ext:efforts:<channel>`): what the attachments need
// of the system. Main opens the file picker and looks at a file's size and at a small thumbnail of an image; it never copies
// anything into an effort (the daemon does, on `attach`) and never sends a file's bytes to the renderer beyond the thumbnail.

/** A file the person chose, as main saw it. */
export interface PickedFile {
  /** Absolute path on disk. */
  path: string
  name: string
  size: number
  isDirectory: boolean
  missing: boolean
}

/** The longest side of an attachment row's thumbnail. */
export const ROW_THUMB_PX = 72
/** The most paths one `look` asks about. */
export const LOOK_MAX = 24

/** What main saw of an attachment: a small data: URL of an image, when it could make one. */
export interface AttachmentLook {
  path: string
  missing: boolean
  thumb?: string
}

export interface EffortsIpc {
  invoke: {
    /** Opens the system's file picker (several at once); [] when cancelled. */
    pick(): PickedFile[]
    /** Looks at files the person dropped or pasted (paths on disk). */
    inspect(paths: string[]): PickedFile[]
    /** Looks at attachments (only inside an effort's attachments folder): gone or not, and a thumbnail of an image. */
    look(paths: string[]): AttachmentLook[]
  }
}
