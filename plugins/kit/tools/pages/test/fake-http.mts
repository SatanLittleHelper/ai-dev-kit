import type { Http, HttpResponse } from '../src/net.mts'

export interface Call {
  url: string
  headers: Record<string, string>
}

export function fakeHttp(handler: (url: string, headers: Record<string, string>) => Partial<HttpResponse> | Error) {
  const calls: Call[] = []
  const http: Http = async (url, init) => {
    calls.push({ url, headers: init.headers })
    const answer = handler(url, init.headers)
    if (answer instanceof Error) throw answer
    return { status: 200, headers: {}, text: '', ...answer }
  }
  return { http, calls }
}

export const confluence = (storage: string, extra: object = {}): Partial<HttpResponse> => ({
  text: JSON.stringify({ title: 'Тест', version: { number: 7 }, body: { storage: { value: storage } }, ...extra }),
})

export const html = (body: string): Partial<HttpResponse> => ({ text: `<html><head><title>Заголовок страницы</title></head><body>${body}</body></html>` })
