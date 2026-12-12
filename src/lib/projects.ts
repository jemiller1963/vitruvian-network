/**
 * Per-project colour, for the band on a card and the chip in the board's filter.
 *
 * Two properties are wanted at once and a bare hash gives only the first:
 *
 *  - **stable** — a project keeps its colour between reloads and between sessions, so
 *    "the violet ones are the platform's" stays learnable. That rules out assigning by
 *    position in the project list, which shifts the moment a project is added.
 *  - **distinct** — no two projects on the board share a colour, or the band answers
 *    nothing. A hash alone cannot promise this: two ids can land on the same bucket.
 *
 * So the hash picks each project's preferred slot and deterministic probing settles
 * collisions, in sorted id order so the outcome never depends on registry or fetch order.
 * A project's colour therefore only moves if another project actually collides with it.
 *
 * Past `palette.length` projects the slots are reused: a wrong-but-stable colour beats
 * an invisible band, and the project name is always on the chip and in the card dialog.
 */
export interface ProjectAccent {
  /** The band down the left edge of a card. */
  band: string
  /** The dot on a filter chip. */
  dot: string
  /** Chip background and text while that project is being shown. */
  chip: string
}

const palette: ProjectAccent[] = [
  { band: 'bg-violet-500', dot: 'bg-violet-500', chip: 'bg-violet-500/20 text-violet-200' },
  { band: 'bg-sky-500', dot: 'bg-sky-500', chip: 'bg-sky-500/20 text-sky-200' },
  { band: 'bg-emerald-500', dot: 'bg-emerald-500', chip: 'bg-emerald-500/20 text-emerald-200' },
  { band: 'bg-amber-500', dot: 'bg-amber-500', chip: 'bg-amber-500/20 text-amber-200' },
  { band: 'bg-rose-500', dot: 'bg-rose-500', chip: 'bg-rose-500/20 text-rose-200' },
  { band: 'bg-teal-500', dot: 'bg-teal-500', chip: 'bg-teal-500/20 text-teal-200' },
  { band: 'bg-fuchsia-500', dot: 'bg-fuchsia-500', chip: 'bg-fuchsia-500/20 text-fuchsia-200' },
  { band: 'bg-lime-500', dot: 'bg-lime-500', chip: 'bg-lime-500/20 text-lime-200' },
  { band: 'bg-orange-500', dot: 'bg-orange-500', chip: 'bg-orange-500/20 text-orange-200' },
  { band: 'bg-indigo-500', dot: 'bg-indigo-500', chip: 'bg-indigo-500/20 text-indigo-200' },
]

/** FNV-1a, 32-bit. Chosen only for being short and stable across runtimes. */
function hash(value: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/**
 * Colour for every project id given, as one map. Takes the whole set rather than one id
 * because distinctness is a property of the set: a per-id function cannot see a collision.
 */
export function projectPalette(projectIds: Iterable<string>): Map<string, ProjectAccent> {
  const ids = [...new Set(projectIds)].sort()
  const taken = new Set<number>()
  const accents = new Map<string, ProjectAccent>()
  for (const id of ids) {
    const preferred = hash(id) % palette.length
    let slot = preferred
    // Probe forward for a free slot; once every slot is taken, keep the preferred one so
    // the colour stays stable rather than depending on how many projects came before.
    for (let step = 0; step < palette.length && taken.has(slot); step += 1) {
      slot = (preferred + step + 1) % palette.length
    }
    taken.add(slot)
    accents.set(id, palette[slot])
  }
  return accents
}

/** The band shown when a row carries no project id at all, e.g. the mock rows. */
export const unknownProjectAccent: ProjectAccent = {
  band: 'bg-white/15',
  dot: 'bg-white/30',
  chip: 'bg-white/10 text-dvn-text-secondary',
}
