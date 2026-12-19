import { expect, it } from 'vitest'
import { parseVideoChapters } from './native-chat-video-chapters'

it('keeps the first label per timestamp and ignores malformed points without losing valid ones', () => {
  expect(
    parseVideoChapters('orca-video:3.25 打开菜单|bad|-1 无效|0 开始|3.250 重复|5.0001 精度超限')
  ).toEqual([
    { time: 0, label: '开始' },
    { time: 3.25, label: '打开菜单' }
  ])
  expect(parseVideoChapters('0 Ordinary title')).toEqual([])
})
