import { expect, test } from 'vitest'
import { findRanges } from './find'

const root = (html: string) => Object.assign(document.createElement('div'), { innerHTML: html })

test('finds text regardless of case, also across formatting', () => {
  const ranges = findRanges(root('<p>One <b>tw</b>o. one TWO</p>'), 'two')
  expect(ranges.map(String)).toEqual(['two', 'TWO'])
})

test('does not match across separate blocks', () => {
  expect(findRanges(root('<p>on</p><p>e</p>'), 'one')).toEqual([])
})

test('an empty query finds nothing', () => {
  expect(findRanges(root('<p>x</p>'), ' ')).toEqual([])
})
