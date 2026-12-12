import { describe, expect, it } from 'vitest'
import { projectPalette, unknownProjectAccent } from './projects'

const ids = ['vitruvian-network', 'inked2gether', 'devatomic-platform', 'heartlines']

describe('projectPalette', () => {
  it('gives every project a colour', () => {
    const accents = projectPalette(ids)
    expect(accents.size).toBe(ids.length)
    for (const id of ids) expect(accents.get(id)?.band).toMatch(/^bg-/)
  })

  it('gives no two projects the same colour', () => {
    const accents = projectPalette(ids)
    const bands = [...accents.values()].map((accent) => accent.band)
    expect(new Set(bands).size).toBe(bands.length)
  })

  it('is stable: the same id keeps its colour whatever order it arrives in', () => {
    const forward = projectPalette(ids)
    const reversed = projectPalette([...ids].reverse())
    for (const id of ids) expect(reversed.get(id)).toEqual(forward.get(id))
  })

  it('keeps a project\'s colour when an unrelated project is added', () => {
    // The reason the palette is not assigned by position in the list: a colour the owner
    // has learned must not move because a new project was registered. It can only move if
    // the newcomer actually collides with it.
    const before = projectPalette(ids)
    const after = projectPalette([...ids, 'a-brand-new-project'])
    const moved = ids.filter((id) => after.get(id)?.band !== before.get(id)?.band)
    expect(moved.length).toBeLessThanOrEqual(1)
  })

  it('ignores duplicate ids', () => {
    expect(projectPalette(['one', 'one', 'two']).size).toBe(2)
  })

  it('still answers for more projects than there are colours', () => {
    const many = Array.from({ length: 24 }, (_, index) => `project-${index}`)
    const accents = projectPalette(many)
    expect(accents.size).toBe(many.length)
    for (const id of many) expect(accents.get(id)?.band).toMatch(/^bg-/)
  })

  it('has a distinct fallback for a row with no project', () => {
    const bands = [...projectPalette(ids).values()].map((accent) => accent.band)
    expect(bands).not.toContain(unknownProjectAccent.band)
  })
})
