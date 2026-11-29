// Link disguise rule: pure, no markdown parser and no DOM, so light bundles (the remote terminal) can import it.
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i

/**
 * The text as the eye reads it: compatibility forms folded (fullwidth dot to ".") and invisible characters dropped. Odd spaces
 * (thin, no-break, ideographic) go BEFORE the folding, because NFKC would turn them into a plain space and hide the trick.
 */
function seen(text: string): string {
  return text.replace(/(?! )\p{Zs}/gu, '').normalize('NFKC')
    .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '').trim()
}

/** The address a link's text spells: its scheme (when written) and host; undefined when the text is no address. */
export function addressOf(text: string): { scheme?: string; host: string } | undefined {
  const t = seen(text)
  if (t === '' || /\s/.test(t)) return undefined
  const withScheme = SCHEME.test(t)
  // Without a scheme only a host-like text counts (a dot between letters, an optional path): "banco.example/login", "www.x.com".
  if (!withScheme && !/^[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+(:\d+)?([/?#]\S*)?$/u.test(t)) return undefined
  try {
    const url = new URL(withScheme ? t : `https://${t}`)
    return { ...(withScheme ? { scheme: url.protocol } : {}), host: url.host.toLowerCase() }
  } catch { return undefined }
}

/**
 * A link whose text is an address other than where it leads (`[https://banco.example](https://evil.example)`): what the text
 * says and the real destination, for the tip and the confirmation before following. undefined when the text is no address or
 * names the same place: the same host, and the same scheme when the text writes one (`www.x.com` for `http://www.x.com`).
 */
export function linkDisguise(text: string, href: string): { shown: string; real: string } | undefined {
  const out = { shown: text.trim(), real: href.trim() }
  let real: URL | undefined
  try { real = new URL(href.trim()) } catch { real = undefined }
  // A name before "@" dresses the destination as another site, whatever the text says (even plain words).
  if (real && (real.username || real.password)) return out
  const said = addressOf(text)
  if (!said) return undefined
  // Text that only reads as an address after folding (invisible or lookalike characters) is a trick in itself.
  if (seen(text) !== text.trim()) return out
  if (!real) return out
  if (said.host !== real.host.toLowerCase()) return out
  if (said.scheme !== undefined && said.scheme !== real.protocol) return out
  return undefined
}
