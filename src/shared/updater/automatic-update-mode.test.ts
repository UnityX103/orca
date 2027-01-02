import { describe, expect, it } from 'vitest'
import * as M from './automatic-update-mode'

const eq = (a: unknown, b: unknown) => expect(a).toEqual(b)

describe('automatic-update-mode', () => {
  it('uses the build default only until a current or legacy updater preference is saved', () => {
    const [n, r, U] = [M.normalizeAutomaticUpdateMode, M.resolveAutomaticUpdateMode, undefined]
    eq([n(U), n(U, U, 'auto'), n(U, true), n(U, false)], ['notify', 'auto', 'auto', 'notify'])
    eq([n('off'), n('off', false), n('notify')], ['off', 'off', 'notify'])
    eq([n('notify', false), n('auto'), n('auto', true)], ['notify', 'auto', 'auto'])
    eq([n('auto', false), r(U), r({}), r({}, 'auto')], ['notify', 'notify', 'notify', 'auto'])
    eq([r({ automaticUpdateMode: 'off' }), r({ automaticUpdates: false })], ['off', 'notify'])
    expect(r({ automaticUpdates: false }, 'auto')).toBe('notify')
    expect(r({ automaticUpdates: true })).toBe('auto')

    const off = M.automaticUpdateSettingsForMode('off')
    expect(off).toEqual({ automaticUpdateMode: 'off', automaticUpdates: false })
    expect(r(off, 'auto')).toBe('off')
    expect(r({ ...off, automaticUpdates: true }, 'auto')).toBe('auto')
  })

  it('computes 6h check delay and treats null or future timestamps as due now', () => {
    const [hr, now, d] = [60 * 60 * 1000, 1_700_000_000_000, M.nextAutoUpdateCheckDelayMs]
    eq([M.AUTO_UPDATE_CHECK_INTERVAL_MS, d(null, now), d(now + 1_000, now)], [6 * hr, 0, 0])
    eq([d(now - 2 * hr, now), d(now - 6 * hr, now)], [4 * hr, 0])
  })
})
