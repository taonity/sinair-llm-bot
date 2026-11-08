'use client'

import { useCallback, useEffect, useState } from 'react'
import { ChevronRight, Workflow } from 'lucide-react'
import ErrorNotification from '@/components/ErrorNotification'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { AdminPanel } from './AdminPanel'
import { consoleApi } from './api'
import { ConfigTab } from './ConfigTab'
import { DataTab, type Column } from './DataTab'
import { formatTime } from './format'
import { PipelinesTab } from './PipelinesTab'
import { ResponseDiagnostic } from './ResponseDiagnostic'
import { RecordTimestamp } from './RecordTimestamp'
import { OutboundTimestamp } from './OutboundTimestamp'
import { consoleLocationUrl, readConsoleLocation, type ConsoleLocation, type TabKey } from './navigation'
import { SummariesTab } from './SummariesTab'
import { AppInfoPanel } from '@/features/info/AppInfoPanel'
import type {
  AccessInfo,
  ChatEvent,
  ChatMessage,
  ConsoleRole,
  OutboundMessage,
} from './types'

function statusBadge(value: string) {
  return (
    <Badge variant="secondary" className="font-normal">
      {value}
    </Badge>
  )
}

export function OutboundPipelineLink({ pipelineRunId }: { pipelineRunId: string | null }) {
  if (!pipelineRunId) {
    return (
      <span
        role="img"
        aria-label="Pipeline unavailable"
        title="Pipeline unavailable"
        className="inline-flex size-6 shrink-0 items-center justify-center text-muted-foreground/40"
      >
        <Workflow className="size-4" aria-hidden="true" />
      </span>
    )
  }
  return (
    <a
      href={`?pipeline=${encodeURIComponent(pipelineRunId)}`}
      title="Open pipeline"
      aria-label="Open pipeline"
      className={buttonVariants({ variant: 'ghost', size: 'icon-xs' })}
    >
      <Workflow aria-hidden="true" />
    </a>
  )
}

const MESSAGE_COLUMNS: Column<ChatMessage>[] = [
  {
    key: 'sentAt',
    label: 'Sent',
    value: (m) => m.sentAt,
    render: (m) => <RecordTimestamp value={m.sentAt} />,
    cellClassName: 'overflow-hidden whitespace-nowrap text-muted-foreground tabular-nums',
    headClassName: 'w-[160px]',
    skeleton: 'w-[85%]',
  },
  {
    key: 'senderLogin',
    label: 'Sender',
    value: (m) => m.senderLogin,
    render: (m) => (
      <span className="record-sender flex min-w-0 items-center gap-1" title={m.senderLogin}>
        <span className="truncate">{m.senderLogin}</span>
        <ChevronRight className="record-chevron hidden size-3 shrink-0 transition-transform" aria-hidden="true" />
      </span>
    ),
    cellClassName: 'truncate font-medium',
    headClassName: 'w-[120px]',
    searchKey: 'senderLogin',
  },
  {
    key: 'messageText',
    mobileContent: true,
    label: 'Message',
    value: (m) => m.messageText,
    cellClassName: 'whitespace-normal break-words leading-snug',
    searchKey: 'messageText',
  },
]

const EVENT_COLUMNS: Column<ChatEvent>[] = [
  {
    key: 'eventTime',
    label: 'Time',
    value: (e) => e.eventTime,
    render: (e) => <RecordTimestamp value={e.eventTime} />,
    cellClassName: 'overflow-hidden whitespace-nowrap text-muted-foreground tabular-nums',
    headClassName: 'w-[160px]',
    skeleton: 'w-[85%]',
  },
  {
    key: 'memberName',
    label: 'Member',
    value: (e) => e.memberName,
    render: (e) => <span className="block truncate" title={e.memberName}>{e.memberName}</span>,
    cellClassName: 'truncate font-medium',
    headClassName: 'w-[30%]',
    searchKey: 'memberName',
  },
  {
    key: 'status',
    label: 'Status',
    value: (e) => e.status,
    render: (e) => statusBadge(e.status),
    headClassName: 'w-[20%]',
    skeleton: 'h-5 w-16 rounded-full',
    searchKey: 'status',
  },
  {
    key: 'eventData',
    mobileContent: true,
    label: 'Data',
    value: (e) => e.eventData ?? '',
    render: (e) => e.eventData ?? '—',
    cellClassName: 'whitespace-normal break-words leading-snug',
    searchKey: 'eventData',
  },
]

const OUTBOUND_COLUMNS: Column<OutboundMessage>[] = [
  {
    key: 'createdAt',
    label: 'Created',
    value: (m) => m.createdAt,
    render: (m) => <OutboundTimestamp value={m.createdAt} label="Created" />,
    cellClassName: 'overflow-hidden whitespace-nowrap text-muted-foreground tabular-nums',
    headClassName: 'w-[160px]',
    skeleton: 'w-[85%]',
  },
  {
    key: 'status',
    label: 'Status',
    value: (m) => m.status,
    render: (m) => statusBadge(m.status),
    headClassName: 'w-[110px]',
    skeleton: 'h-5 w-14 rounded-full',
    searchKey: 'status',
  },
  {
    key: 'messageText',
    mobileContent: true,
    label: 'Message',
    value: (m) => m.messageText,
    cellClassName: 'whitespace-normal break-words leading-snug',
    searchKey: 'messageText',
  },
  {
    key: 'sentAt',
    label: 'Sent',
    value: (m) => m.sentAt ?? '',
    render: (m) => <OutboundTimestamp value={m.sentAt} label="Sent" createdAt={m.createdAt} />,
    cellClassName: 'overflow-hidden whitespace-nowrap text-muted-foreground tabular-nums',
    headClassName: 'w-[160px]',
    skeleton: 'w-[85%]',
  },
]

export default function DataConsole({ onAccessChange }: { onAccessChange?: (access: AccessInfo) => void }) {
  const [access, setAccess] = useState<AccessInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<TabKey>('messages')
  const [pipelineId, setPipelineId] = useState<string | null>(null)
  const [outboundId, setOutboundId] = useState<string | null>(null)
  const [visited, setVisited] = useState<Set<TabKey>>(() => new Set<TabKey>(['messages']))

  const selectTab = useCallback((next: TabKey) => {
    setTab(next)
    setVisited((prev) => {
      if (prev.has(next)) return prev
      const updated = new Set(prev)
      updated.add(next)
      return updated
    })
  }, [])

  const restoreLocation = useCallback((location: ConsoleLocation) => {
    selectTab(location.tab)
    setPipelineId(location.pipelineId)
    setOutboundId(location.outboundId)
  }, [selectTab])

  const navigate = useCallback((location: ConsoleLocation) => {
    const url = consoleLocationUrl(window.location.href, location)
    if (url !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      window.history.pushState(null, '', url)
    }
    restoreLocation(location)
  }, [restoreLocation])

  const updateAccess = useCallback((info: AccessInfo) => {
    setAccess(info)
    onAccessChange?.(info)
  }, [onAccessChange])

  const loadAccess = useCallback(async () => {
    try {
      updateAccess(await consoleApi.getAccess())
    } catch {
      setError('Failed to load access information.')
    } finally {
      setLoading(false)
    }
  }, [updateAccess])

  useEffect(() => {
    void loadAccess()
  }, [loadAccess])

  useEffect(() => {
    const restoreFromUrl = () => {
      let location = readConsoleLocation(window.location.search)
      if (location.tab === 'admin' && access?.isAdmin === false) {
        location = { tab: 'messages', pipelineId: null, outboundId: null }
      }
      const url = consoleLocationUrl(window.location.href, location)
      if (url !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
        window.history.replaceState(null, '', url)
      }
      restoreLocation(location)
    }
    restoreFromUrl()
    window.addEventListener('popstate', restoreFromUrl)
    return () => window.removeEventListener('popstate', restoreFromUrl)
  }, [access?.isAdmin, restoreLocation])

  if (loading) {
    return (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }

  if (access && !access.canView) {
    return (
      <div className="flex flex-col gap-3">
        {error && <ErrorNotification message={error} onClose={() => setError(null)} />}
        <AccessGate access={access} onUpdated={updateAccess} onError={setError} />
      </div>
    )
  }

  if (!access) {
    return error ? (
      <ErrorNotification message={error} onClose={() => setError(null)} />
    ) : null
  }

  const canEdit = access.canEdit

  const tabItems: Record<string, string> = {
    messages: 'Messages',
    events: 'Events',
    outbound: 'Outbound',
    pipelines: 'Pipelines',
    summaries: 'Summaries',
    config: 'Config',
    ...(access.isAdmin ? { admin: 'Admin' } : {}),
    about: 'About',
  }

  return (
    <div className="flex flex-col gap-3">
      {error && <ErrorNotification message={error} onClose={() => setError(null)} />}

      <Tabs value={tab} onValueChange={(value) => navigate({
        tab: (value ?? 'messages') as TabKey,
        pipelineId: value === 'pipelines' ? pipelineId : null,
        outboundId: value === 'outbound' ? outboundId : null,
      })}>
        <div className="console-navigation flex flex-wrap items-center justify-between gap-2">
          <TabsList aria-label="Console sections" className="grid h-auto w-full grid-cols-[repeat(auto-fit,minmax(80px,1fr))] gap-1 bg-transparent p-0 group-data-horizontal/tabs:h-auto lg:flex lg:w-fit lg:flex-wrap lg:justify-start">
            {Object.entries(tabItems).map(([value, label]) => (
              <TabsTrigger key={value} value={value} className="h-8 min-h-9 flex-none border-border px-2 text-xs sm:min-h-8 lg:border-transparent lg:text-sm lg:data-active:bg-transparent lg:group-data-[variant=default]/tabs-list:data-active:shadow-none lg:data-active:after:opacity-100 dark:lg:data-active:border-transparent dark:lg:data-active:bg-transparent">
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
          <UpgradeAccessControl access={access} onUpdated={updateAccess} onError={setError} />
        </div>

        <TabsContent value="messages" className="pt-2" keepMounted>
          {visited.has('messages') && (
            <DataTab<ChatMessage>
              columns={MESSAGE_COLUMNS}
              tableClassName="compact-records message-records"
              expandOnRowClick
              expand={(message) => message.botResponse
                ? <ResponseDiagnostic state={message.botResponse} />
                : <p className="text-xs text-muted-foreground">No response assessment recorded.</p>}
              rowKey={(m) => m.id}
              load={(page, size, q, field, direction) =>
                consoleApi.listChatMessages(page, size, q, field, direction)
              }
              locate={(m, size, direction) =>
                consoleApi.locateChatMessage(m.id, size, direction).then((r) => r.page)
              }
              roomAccessor={(m) => m.roomTarget}
              canEdit={canEdit}
              onDelete={(m) => consoleApi.deleteChatMessage(m.id)}
              emptyLabel="No chat messages."
              sortLabel="sent time"
              onError={setError}
            />
          )}
        </TabsContent>

        <TabsContent value="events" className="pt-2" keepMounted>
          {visited.has('events') && (
            <DataTab<ChatEvent>
              columns={EVENT_COLUMNS}
              tableClassName="compact-records event-records"
              rowKey={(e) => e.id}
              load={(page, size, q, field, direction) =>
                consoleApi.listChatEvents(page, size, q, field, direction)
              }
              locate={(e, size, direction) =>
                consoleApi.locateChatEvent(e.id, size, direction).then((r) => r.page)
              }
              roomAccessor={(e) => e.roomTarget}
              canEdit={canEdit}
              onDelete={(e) => consoleApi.deleteChatEvent(e.id)}
              emptyLabel="No events."
              sortLabel="event time"
              onError={setError}
            />
          )}
        </TabsContent>

        <TabsContent value="outbound" className="pt-2" keepMounted>
          {visited.has('outbound') && (
            <DataTab<OutboundMessage>
              columns={OUTBOUND_COLUMNS}
              tableClassName="outbound-records"
              initialFocusId={outboundId}
              locateById={(id, size, direction) => consoleApi.locateOutboundMessage(id, size, direction).then((result) => result.page)}
              rowKey={(m) => m.id}
              load={(page, size, q, field, direction) =>
                consoleApi.listOutboundMessages(page, size, q, field, direction)
              }
              locate={(m, size, direction) =>
                consoleApi.locateOutboundMessage(m.id, size, direction).then((r) => r.page)
              }
              roomAccessor={(m) => m.roomTarget}
              canEdit={canEdit}
              rowActions={(m) => <OutboundPipelineLink pipelineRunId={m.pipelineRunId} />}
              onDelete={(m) => consoleApi.deleteOutboundMessage(m.id)}
              emptyLabel="No outbound messages."
              sortLabel="created time"
              onError={setError}
            />
          )}
        </TabsContent>

        <TabsContent value="pipelines" className="pt-2" keepMounted>
          {visited.has('pipelines') && (
            <PipelinesTab
              selectedPipelineId={pipelineId}
              onPipelineSelect={(id) => navigate({ tab: 'pipelines', pipelineId: id, outboundId: null })}
              onError={setError}
            />
          )}
        </TabsContent>

        <TabsContent value="summaries" className="console-inset pt-2" keepMounted>
          {visited.has('summaries') && <SummariesTab canEdit={canEdit} onError={setError} />}
        </TabsContent>

        <TabsContent value="config" className="console-inset pt-2" keepMounted>
          {visited.has('config') && <ConfigTab canEdit={access.isOwner} onError={setError} />}
        </TabsContent>

        {access.isAdmin && (
          <TabsContent value="admin" className="pt-2" keepMounted>
            {visited.has('admin') && <AdminPanel access={access} onError={setError} />}
          </TabsContent>
        )}

        <TabsContent value="about" className="console-inset pt-2" keepMounted>
          {visited.has('about') && <AppInfoPanel />}
        </TabsContent>
      </Tabs>
    </div>
  )
}

function AccessGate({
  access,
  onUpdated,
  onError,
}: {
  access: AccessInfo
  onUpdated: (info: AccessInfo) => void
  onError: (message: string) => void
}) {
  const [desiredRole, setDesiredRole] = useState<ConsoleRole>('VIEWER')
  const [submitting, setSubmitting] = useState(false)

  const submit = async () => {
    setSubmitting(true)
    try {
      const updated = await consoleApi.requestAccess(desiredRole)
      if (updated) onUpdated(updated)
    } catch {
      onError('Failed to submit access request.')
    } finally {
      setSubmitting(false)
    }
  }

  if (access.accessStatus === 'PENDING') {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Access pending</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          Your request for <strong>{access.requestedRole ?? 'access'}</strong>{' '}is awaiting an
          admin&apos;s approval.
        </CardContent>
      </Card>
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Request access</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          You don&apos;t have access to the data console yet.
          {access.accessStatus === 'REJECTED' && ' Your previous request was rejected.'}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            items={{ VIEWER: 'Viewer (read-only)', EDITOR: 'Editor (read & modify)' }}
            value={desiredRole}
            onValueChange={(v) => setDesiredRole((v ?? 'VIEWER') as ConsoleRole)}
          >
            <SelectTrigger className="w-[220px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="VIEWER">Viewer (read-only)</SelectItem>
              <SelectItem value="EDITOR">Editor (read &amp; modify)</SelectItem>
            </SelectContent>
          </Select>
          <Button disabled={submitting} onClick={submit}>
            {submitting ? 'Submitting…' : 'Request access'}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

function UpgradeAccessControl({
  access,
  onUpdated,
  onError,
}: {
  access: AccessInfo
  onUpdated: (info: AccessInfo) => void
  onError: (message: string) => void
}) {
  const [submitting, setSubmitting] = useState(false)
  const [confirming, setConfirming] = useState(false)

  if (!access.canView || access.canEdit || access.isAdmin) return null

  if (access.accessStatus === 'PENDING') {
    return <span className="text-xs text-muted-foreground">Editor request pending</span>
  }

  const requestUpgrade = async () => {
    setSubmitting(true)
    try {
      const updated = await consoleApi.requestAccess('EDITOR')
      if (updated) onUpdated(updated)
    } catch {
      onError('Failed to request upgrade.')
    } finally {
      setSubmitting(false)
      setConfirming(false)
    }
  }

  if (confirming) {
    return (
      <div className="flex items-center gap-1">
        <span className="text-xs text-muted-foreground">Request editor access?</span>
        <Button size="xs" disabled={submitting} onClick={requestUpgrade}>
          {submitting ? 'Requesting…' : 'Confirm'}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          className="text-muted-foreground"
          disabled={submitting}
          onClick={() => setConfirming(false)}
        >
          Cancel
        </Button>
      </div>
    )
  }

  return (
    <Button
      size="xs"
      variant="ghost"
      className="text-muted-foreground"
      onClick={() => setConfirming(true)}
    >
      Request editor access
    </Button>
  )
}
