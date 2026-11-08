import type { PipelineRun } from './types'

export async function preparePipelineDownload(
  runs: readonly Pick<PipelineRun, 'id' | 'createdAt'>[],
  signal: AbortSignal,
  onProgress: (completed: number) => void,
): Promise<{ filename: string; content: string }> {
  if (runs.length === 0) throw new Error('Select at least one pipeline.')
  const ordered = [...runs].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id))
  const bundles: string[] = []
  for (const run of ordered) {
    signal.throwIfAborted()
    const response = await fetch(`/api/console/pipeline-runs/${encodeURIComponent(run.id)}/export`, {
      credentials: 'same-origin',
      signal,
    })
    if (!response.ok || !response.headers.get('content-type')?.includes('text/markdown')) {
      throw new Error(`Could not export pipeline ${run.id}. Nothing was downloaded; your selection is kept.`)
    }
    bundles.push(await response.text())
    onProgress(bundles.length)
  }
  signal.throwIfAborted()
  return {
    filename: `pipelines-${ordered[0]!.createdAt.slice(0, 10)}-${ordered.length}.md`,
    content: `# Pipeline debug collection\n\n${ordered.length} pipeline${ordered.length === 1 ? '' : 's'}, oldest first.\n\n---\n\n${bundles.join('\n\n---\n\n')}`,
  }
}
