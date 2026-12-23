import { expect, it } from 'vitest'
import { startLayout } from './startLayout'

it('restores Explorer after document focus collapsed the panels, without changing visible widths', () => {
  const hidden = { 'root-left': 0, 'root-center': 100, 'root-right': 0 }
  expect(startLayout(hidden)).toEqual({ 'root-left': 20, 'root-center': 80, 'root-right': 0 })
  const custom = { 'root-left': 24, 'root-center': 60, 'root-right': 16 }
  expect(startLayout(custom)).toBe(custom)
  expect(startLayout(undefined)).toBeUndefined()
})
