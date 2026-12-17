import { describe, expect, it } from 'vitest'
import { statsFromMastery, type StudyGraphNode } from '../../src/utils/study/studyGraph'
import {
  branchColor, BranchHighlight, childrenByParent, fontForDepth, retentionColor, subtreeIds, syncForceGraph, UNASSESSED_COLOR,
} from '../../src/utils/study/studyGraphForce'

const node = (id: string, children: StudyGraphNode[] = []): StudyGraphNode => ({
  id, name: id, children, stats: statsFromMastery(),
})

describe('study graph hover', () => {
  const tree = node('root', [node('topic', [node('child', [node('leaf')])]), node('other')])
  const { nodes } = syncForceGraph(tree, new Map(), 800, 600)
  const byId = new Map(nodes.map(n => [n.id, n]))
  const kids = childrenByParent(nodes)

  it('ignores a passing pointer and cancels pending descendants on exit', () => {
    const glow = new BranchHighlight()
    glow.target('topic', 0, false)
    expect(glow.update(60, byId, kids)).toBeNull()
    glow.target('', 60, false)
    glow.update(200, byId, kids)
    expect(glow.strength.size).toBe(0)
    expect(glow.animating).toBe(false)
    glow.target('topic', 200, false)
    glow.update(310, byId, kids)
    expect([...glow.strength.keys()]).toEqual(['topic'])
    glow.target('', 310, false)
    glow.update(390, byId, kids)
    expect([...glow.strength.keys()]).toEqual(['topic'])
    glow.update(420, byId, kids)
    expect(glow.strength.size).toBe(0)
    expect(glow.animating).toBe(false)
  })

  it('overlaps generations and retargets from the last visible color', () => {
    const glow = new BranchHighlight()
    glow.target('topic', 0, false)
    glow.update(150, byId, kids)
    const child = glow.strength.get('child')!
    expect(child).toBeGreaterThan(0)
    expect(child).toBeLessThan(glow.strength.get('topic')!)
    expect(glow.strength.has('leaf')).toBe(false)
    glow.target('child', 150, false)
    glow.update(150, byId, kids)
    expect(glow.strength.get('child')).toBeCloseTo(child)
    glow.update(330, byId, kids)
    expect([...glow.strength]).toEqual([['child', 1], ['leaf', 1]])
    expect(glow.animating).toBe(false)
  })

  it('fades the whole subtree together with reduced motion', () => {
    const glow = new BranchHighlight()
    glow.target('topic', 0, true)
    glow.update(120, byId, kids)
    expect(glow.strength.size).toBe(3)
    expect(new Set(glow.strength.values()).size).toBe(1)
    expect(glow.strength.get('topic')).toBeLessThan(1)
  })
})

describe('study graph overview', () => {
  it('highlights the hovered topic and all descendants without following cross-links', () => {
    const tree = node('root', [node('topic', [node('child', [node('leaf')])]), node('other')])
    tree.extraLinks = [{ from: 'leaf', to: 'other' }]
    const { nodes } = syncForceGraph(tree, new Map(), 800, 600)
    const children = childrenByParent(nodes)
    expect([...subtreeIds('topic', children)]).toEqual(['topic', 'child', 'leaf'])
    expect([...subtreeIds('leaf', children)]).toEqual(['leaf'])
    expect(subtreeIds('root', children).size).toBe(nodes.length)
  })

  it.each([false, true])('preserves retention contrast in orange on hover (dark=%s)', dark => {
    const ramp = Array.from({ length: 101 }, (_, i) => branchColor(i / 100, dark))
    expect(branchColor(null, dark)).toBe(ramp[0])
    expect(ramp[0]).toBe('#ffd28a')
    expect(ramp[25]).toBe('#ffbd42')
    const green = (hex: string) => parseInt(hex.slice(3, 5), 16)
    for (let i = 1; i < ramp.length; i++) {
      expect(green(ramp[i])).toBeLessThanOrEqual(green(ramp[i - 1]))
    }
    expect(Math.abs(green(ramp[100]) - green(ramp[0]))).toBeGreaterThan(75)
  })

  it.each([false, true])('uses a continuous neutral ramp with increasing contrast (dark=%s)', dark => {
    const color = (value: number | null) => retentionColor(value, dark)
    expect(color(null)).toBe(UNASSESSED_COLOR)
    expect(color(null)).not.toBe(color(0))
    expect(color(-1)).toBe(color(0))
    expect(color(2)).toBe(color(1))

    const grey = (hex: string) => {
      const channel = hex.slice(1, 3)
      expect(hex).toBe('#' + channel.repeat(3))
      return parseInt(channel, 16)
    }
    const luminance = (channel: number) => ((channel / 255 + 0.055) / 1.055) ** 2.4 + 0.05
    const background = luminance(dark ? 44 : 255)
    const colors = Array.from({ length: 101 }, (_, i) => color(i / 100))
    expect(grey(color(null))).toBeGreaterThan(160)
    expect(grey(color(0))).toBeGreaterThanOrEqual(150)
    for (const fill of colors.slice(40)) {
      const value = luminance(grey(fill))
      expect(dark ? value / background : background / value).toBeGreaterThanOrEqual(3)
    }
    for (let i = 1; i < colors.length; i++) {
      const delta = (grey(colors[i]) - grey(colors[i - 1])) * (dark ? 1 : -1)
      expect(delta).toBeGreaterThan(0)
      expect(delta).toBeLessThanOrEqual(2)
    }
  })

  it('keeps a 26-topic radial tree compact when the workspace grows', () => {
    const tree = node('Python', [3, 4, 2, 2, 2, 1, 2, 2].map((count, i) =>
      node(String(i), Array.from({ length: count }, (_, j) => node(`${i}-${j}`)))))
    const layout = (w: number, h: number) => syncForceGraph(tree, new Map(), w, h).nodes
    const nodes = layout(678, 662)
    expect(nodes).toHaveLength(27)
    expect(layout(1440, 960).map(n => n.ring)).toEqual(nodes.map(n => n.ring))
    for (const n of nodes) {
      expect(Math.hypot(n.tx - 339, n.ty - 331)).toBeCloseTo(n.ring)
      expect(n.ring).toBeLessThan(240)
    }
  })

  it('reserves more space for crowded rings without shrinking the outer labels', () => {
    const tree = node('root', Array.from({ length: 40 }, (_, i) => node(String(i))))
    const { nodes } = syncForceGraph(tree, new Map(), 800, 600)
    expect(nodes[1].ring * 2 * Math.PI / 40).toBeGreaterThanOrEqual(40)
    for (const depth of [2, 3, 6]) {
      expect(fontForDepth(depth)).toBeGreaterThanOrEqual(13)
      expect(Math.round(fontForDepth(depth, 0.85) * 0.85)).toBeGreaterThanOrEqual(12)
    }
  })
})
