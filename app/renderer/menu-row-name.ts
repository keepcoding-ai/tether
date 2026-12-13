// The accessible name of a menu row: its label. The row's content also holds the marks' buttons (pin, star, hide: shown while
// the row has the focus) and the shortcut, and a submenu row holds its whole submenu, so a name taken from the content was all of
// that read together. Pure.

/** The row's name: its label, and "pede atenção" when it wears the attention dot (the dot itself is not read twice). */
export function menuRowName(item: { label: string; attention?: boolean }): string {
  return item.attention ? `${item.label}, pede atenção` : item.label
}
