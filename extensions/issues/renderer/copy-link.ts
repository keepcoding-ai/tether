// "Link copiado" is said only when it happened.
import type { TetherUi } from '../../../app/renderer/ext-api.ts'

export async function copyAndTell(ui: { shell: Pick<TetherUi['shell'], 'writeClipboard'>; toast: Pick<TetherUi['toast'], 'show'> }, url: string): Promise<boolean> {
  const copied = await ui.shell.writeClipboard(url)
  ui.toast.show({ text: copied ? 'Link copiado' : 'Não consegui copiar o link', ms: 2500 })
  return copied
}
