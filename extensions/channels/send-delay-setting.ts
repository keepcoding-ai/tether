// The setting of the person's delayed send (renderer/send-delay.ts): its key, choices and default, shared by the manifest and the
// renderer (no DOM, no host).

/** `extensions.channels.sendDelay`: seconds as a string, '0' is off (the box sends at once). */
export const SEND_DELAY_KEY = 'sendDelay'
export const SEND_DELAY_CHOICES = ['0', '2', '3', '5', '10'] as const
export const SEND_DELAY_LABELS = ['Desligado', '2 s', '3 s', '5 s', '10 s'] as const
/** The prototype's default. */
export const SEND_DELAY_DEFAULT = '3'
