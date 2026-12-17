import assert from 'node:assert/strict'
import test from 'node:test'
import { classify, confluenceId, normalize, webId } from '../src/url.mts'

test('U11: эквивалентные адреса дают один id', () => {
  const same = [
    'https://Wiki.Example.com/a/?utm_source=x#frag',
    'https://wiki.example.com:443/a',
    'HTTPS://wiki.example.com/a/',
  ]
  assert.equal(new Set(same.map(url => webId(normalize(url)))).size, 1)
})

test('U12: разные схема, порт и значимый query дают разные id', () => {
  const ids = [
    'http://h.example/a',
    'https://h.example/a',
    'https://h.example:8080/a',
    'https://h.example:8081/a',
    'https://h.example/a?x=1',
    'https://h.example/a?x=2',
  ].map(url => webId(normalize(url)))
  assert.equal(new Set(ids).size, ids.length)
})

test('U13: схема входит в идентификатор Confluence', () => {
  assert.notEqual(
    confluenceId(normalize('http://localhost/x'), '1'),
    confluenceId(normalize('https://localhost/x'), '1'),
  )
})

test('U28: классификация ссылок', () => {
  const base = 'https://wiki.example.com'
  const own = classify('https://wiki.example.com/pages/viewpage.action?pageId=5', base)
  assert.deepEqual(own, { kind: 'confluence', ref: { pageId: '5' } })
  assert.deepEqual(classify('https://other.example.com/wiki/spaces/A/pages/9/T', base), { kind: 'needs-config', reason: 'origin-mismatch' })
  assert.deepEqual(classify('https://wiki.example.com/display/DOC/Page', undefined), { kind: 'needs-config', reason: 'no-base-url' })
  assert.deepEqual(classify('https://example.com/blog/post', base), { kind: 'web' })
})
