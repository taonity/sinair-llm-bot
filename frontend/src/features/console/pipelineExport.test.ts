import { afterEach, describe, expect, it, vi } from 'vitest'
import { preparePipelineDownload } from './pipelineExport'

const runs = [
  { id: 'newer', createdAt: '2026-06-15T10:25:00Z' },
  { id: 'older', createdAt: '2026-06-15T10:24:00Z' },
]

afterEach(() => vi.unstubAllGlobals())

describe('pipeline collection download', () => {
  it('preserves complete bundles in chronological order and reports progress', async () => {
    const first = '# Pipeline debug bundle\n\n````text\n{"request":"first"}\n````\n'
    const second = '# Pipeline debug bundle\n\n## Raw persisted records\nlast response\n'
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(first, { headers: { 'content-type': 'text/markdown;charset=UTF-8' } }))
      .mockResolvedValueOnce(new Response(second, { headers: { 'content-type': 'text/markdown' } }))
    vi.stubGlobal('fetch', fetch)
    const progress = vi.fn()
    const signal = new AbortController().signal

    const result = await preparePipelineDownload(runs, signal, progress)

    expect(result.filename).toBe('pipelines-2026-06-15-2.md')
    expect(result.content).toContain(`${first}\n\n---\n\n${second}`)
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/console/pipeline-runs/older/export',
      '/api/console/pipeline-runs/newer/export',
    ])
    expect(fetch).toHaveBeenCalledWith(expect.any(String), { credentials: 'same-origin', signal })
    expect(progress.mock.calls).toEqual([[1], [2]])
    expect(runs[0]!.id).toBe('newer')
  })

  it.each([401, 403, 404, 500])('rejects the whole collection when a bundle returns %s', async (status) => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response('complete', { headers: { 'content-type': 'text/markdown' } }))
      .mockResolvedValueOnce(new Response('error', { status })))

    await expect(preparePipelineDownload(runs, new AbortController().signal, vi.fn()))
      .rejects.toThrow('Nothing was downloaded; your selection is kept.')
  })

  it('rejects a login page returned after an expired session', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>Log in</html>', {
      headers: { 'content-type': 'text/html' },
    })))

    await expect(preparePipelineDownload(runs, new AbortController().signal, vi.fn()))
      .rejects.toThrow('Could not export pipeline older')
  })

  it('stops fetching when cancelled and never returns a partial collection', async () => {
    const controller = new AbortController()
    const fetch = vi.fn().mockResolvedValue(new Response('complete', { headers: { 'content-type': 'text/markdown' } }))
    vi.stubGlobal('fetch', fetch)

    await expect(preparePipelineDownload(runs, controller.signal, () => controller.abort()))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('does not fetch when nothing is selected', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)

    await expect(preparePipelineDownload([], new AbortController().signal, vi.fn()))
      .rejects.toThrow('Select at least one pipeline.')
    expect(fetch).not.toHaveBeenCalled()
  })
})
