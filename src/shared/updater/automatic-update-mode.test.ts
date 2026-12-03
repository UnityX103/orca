import { expect, it } from 'vitest'
import { automaticUpdateSettingsForMode, resolveAutomaticUpdateMode } from './automatic-update-mode'

it('uses the build default only until a current or legacy updater preference is saved', () => {
  expect(resolveAutomaticUpdateMode({}, 'auto')).toBe('auto')
  expect(resolveAutomaticUpdateMode({})).toBe('notify')
  expect(resolveAutomaticUpdateMode({ automaticUpdates: false }, 'auto')).toBe('notify')
  expect(resolveAutomaticUpdateMode({ automaticUpdates: true })).toBe('auto')

  const off = automaticUpdateSettingsForMode('off')
  expect(off).toEqual({ automaticUpdateMode: 'off', automaticUpdates: false })
  expect(resolveAutomaticUpdateMode(off, 'auto')).toBe('off')
  expect(resolveAutomaticUpdateMode({ ...off, automaticUpdates: true }, 'auto')).toBe('auto')
})
