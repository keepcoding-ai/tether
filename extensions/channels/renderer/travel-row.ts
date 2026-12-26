// The row of the channels in the screen "O que eu crio viaja" (../../sync/renderer/travel-feed.ts): they do not travel yet, and it says so.
import type { TravelSource } from '../../sync/renderer/travel-feed.ts'

export const channelsRow: TravelSource = {
  kind: 'channels',
  count: (n) => `${n} ${n === 1 ? 'canal' : 'canais'}`,
  view: () => ({ state: 'soon', line: 'Ainda não viajam: os canais e as conversas ficam nesta máquina.', waits: [] }),
  look: () => Promise.resolve(),
  onDidChange: () => ({ dispose: () => {} }),
}
