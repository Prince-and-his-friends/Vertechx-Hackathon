import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { expect, test } from 'vitest'
import CenterPWA from '../pages/CenterPWA.jsx'

const store = new Map()
if (typeof globalThis.sessionStorage === 'undefined') {
  globalThis.sessionStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  }
}

test('CenterPWA renders cleanly for valid and invalid center routes', () => {
  const html401 = renderToStaticMarkup(
    <MemoryRouter initialEntries={['/center/401']}>
      <Routes>
        <Route path="/center/:id" element={<CenterPWA />} />
      </Routes>
    </MemoryRouter>,
  )
  expect(html401).toContain('Center PWA · Center 401')
  expect(html401).toContain('CENTER 401')

  const htmlBad = renderToStaticMarkup(
    <MemoryRouter initialEntries={['/center/999']}>
      <Routes>
        <Route path="/center/:id" element={<CenterPWA />} />
      </Routes>
    </MemoryRouter>,
  )
  expect(htmlBad).toContain('BAD_CENTER')
})
