// The quick-open extension's channels between its renderer and main sides (the bus `ext:quick-open:<channel>`,
// app/shared/ext-ipc.ts). They replace the core's bespoke `quickopen:search/refresh/end` channels. Main validates every
// argument: they come from the renderer.
import type { ProjectRef, QuickOpenResult } from '../../app/shared/quick-open.ts'

export interface QuickOpenChannels {
  invoke: {
    /**
     * The files under the pane's opening folder (the notes folder without one) ranked for the query, with the recently
     * opened ones (`recent`, absolute paths, newest first) on top. `projects` are the known projects, where a pasted path is also looked for. Null when a newer search replaced this one before it ran.
     */
    search: (paneCwd: string | undefined, query: string, recent: string[], projects: ProjectRef[]) => QuickOpenResult | null
    /**
     * The files of the other projects ranked together, each with its `project` (the folder is relative to it); nothing
     * of the pane's own root. `pending` while a project is still being read: ask again. Null when a newer call replaced it.
     */
    searchOthers: (paneCwd: string | undefined, query: string, projects: ProjectRef[]) => QuickOpenResult | null
  }
  send: {
    /** The box opened: a new search session, main lists the root now and, in the background, the other `projects` whose lists are old. */
    refresh: (paneCwd: string | undefined, projects?: ProjectRef[]) => void
    /** The box closed: main drops the session's list and cache; the other projects' lists stay a while. */
    end: () => void
  }
}
