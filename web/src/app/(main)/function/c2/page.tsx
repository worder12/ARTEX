"use client";

// C2 console — VShell-style operator layout: dashboard (stat cards + live
// events), sessions (workbench per session: terminal / files / processes),
// payload generation, listeners and the full event log. All data refreshes on
// a 5s poll; events also stream over SSE.

import * as React from "react";
import {
  ActivityIcon,
  CopyIcon,
  CrosshairIcon,
  CpuIcon,
  InfoIcon,
  ListChecksIcon,
  MonitorIcon,
  PlayIcon,
  PlusIcon,
  PowerIcon,
  RefreshCwIcon,
  SquareIcon,
  TerminalIcon,
  Trash2Icon,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { api, sseUrl } from "@/lib/api";
import type { C2Event, C2Listener, C2Session, C2Task } from "@/lib/types";
import { intlLocale, t } from "@/i18n";

import { SessionWorkbench } from "./_components/session-workbench";

const REFRESH_MS = 5000;

function fmtTime(v: string | undefined): string {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(intlLocale, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function statusBadge(status: string) {
  const map: Record<string, string> = {
    running: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
    active: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
    stopped: "bg-muted text-muted-foreground",
    sleeping: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
    error: "bg-red-500/15 text-red-600 dark:text-red-400",
    failed: "bg-red-500/15 text-red-600 dark:text-red-400",
    dead: "bg-red-500/15 text-red-600 dark:text-red-400",
  };
  return (
    <Badge variant="secondary" className={cn("font-mono text-[11px]", map[status])}>
      {status}
    </Badge>
  );
}

function StatCard({
  icon,
  label,
  value,
  sub,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub?: string;
}) {
  return (
    <Card>
      <CardContent className="flex items-center gap-3 p-4">
        <div className="bg-primary/10 text-primary flex size-10 shrink-0 items-center justify-center rounded-lg">
          {icon}
        </div>
        <div className="min-w-0">
          <div className="text-2xl leading-none font-bold tabular-nums">{value}</div>
          <div className="text-muted-foreground truncate text-xs">{label}</div>
          {sub && <div className="text-muted-foreground truncate text-[11px]">{sub}</div>}
        </div>
      </CardContent>
    </Card>
  );
}

export default function C2Page() {
  const [listeners, setListeners] = React.useState<C2Listener[]>([]);
  const [sessions, setSessions] = React.useState<C2Session[]>([]);
  const [recentTasks, setRecentTasks] = React.useState<C2Task[]>([]);
  const [events, setEvents] = React.useState<C2Event[]>([]);
  const [loading, setLoading] = React.useState(true);

  const [createOpen, setCreateOpen] = React.useState(false);
  const [form, setForm] = React.useState({
    name: "",
    type: "http_beacon",
    port: "4443",
    callback_host: "",
    callback_port: "",
    callback_scheme: "https",
  });

  // payload generator state
  const [genListener, setGenListener] = React.useState("");
  const [genKind, setGenKind] = React.useState("curl_http");
  const [genHost, setGenHost] = React.useState("");
  const [genCmd, setGenCmd] = React.useState("");
  const [genBusy, setGenBusy] = React.useState(false);

  const [workbench, setWorkbench] = React.useState<C2Session | null>(null);

  // session detail (note / sleep) state
  const [detailFor, setDetailFor] = React.useState<C2Session | null>(null);
  const [noteDraft, setNoteDraft] = React.useState("");
  const [noteSaving, setNoteSaving] = React.useState(false);
  const [sleepDraft, setSleepDraft] = React.useState("5");
  const [jitterDraft, setJitterDraft] = React.useState("0");

  const refresh = React.useCallback(() => {
    api
      .c2Listeners()
      .then((r) => setListeners(r.listeners))
      .catch(() => undefined);
    api
      .c2Sessions()
      .then((r) => setSessions(r.sessions))
      .catch(() => undefined);
    api
      .c2Tasks("", 100)
      .then((r) => setRecentTasks(r.tasks))
      .catch(() => undefined);
  }, []);

  React.useEffect(() => {
    refresh();
    api
      .c2Events(50)
      .then((r) => setEvents(r.events ?? []))
      .catch(() => undefined)
      .finally(() => setLoading(false));
    const timer = window.setInterval(refresh, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  React.useEffect(() => {
    const es = new EventSource(sseUrl("/api/c2/events/stream"));
    es.onmessage = (ev) => {
      try {
        const e = JSON.parse(ev.data) as C2Event;
        setEvents((cur) => [e, ...cur].slice(0, 300));
      } catch {
        /* keep-alive comments land here */
      }
    };
    return () => es.close();
  }, []);

  const openDetail = (s: C2Session) => {
    setDetailFor(s);
    setNoteDraft(s.note ?? "");
    setSleepDraft(String(s.sleepSeconds || 5));
    setJitterDraft(String(s.jitterPercent || 0));
  };

  const saveNote = () => {
    if (!detailFor) return;
    setNoteSaving(true);
    api
      .c2SessionNote(detailFor.id, noteDraft.trim())
      .then(() => {
        toast.success(t("Note saved"));
        refresh();
      })
      .catch((e) => toast.error(t("Save failed: {error}", { error: (e as Error).message })))
      .finally(() => setNoteSaving(false));
  };

  const saveSleep = () => {
    if (!detailFor) return;
    const sleep = Number.parseInt(sleepDraft, 10);
    const jitter = Number.parseInt(jitterDraft, 10);
    if (!Number.isFinite(sleep) || sleep < 1 || !Number.isFinite(jitter) || jitter < 0 || jitter > 100) {
      toast.error(t("Sleep must be ≥1s and jitter 0-100"));
      return;
    }
    api
      .c2SessionSleep(detailFor.id, sleep, jitter)
      .then(() => {
        toast.success(t("Sleep updated — effective on the next check-in"));
        refresh();
      })
      .catch((e) => toast.error(t("Update failed: {error}", { error: (e as Error).message })));
  };

  const killSession = (s: C2Session) => {
    if (!window.confirm(t('Kill session "{id}"? The implant is told to exit.', { id: s.id }))) return;
    api
      .c2SessionKill(s.id)
      .then(() => {
        toast.success(t("Session killed"));
        refresh();
      })
      .catch((e) => toast.error(t("Operation failed: {error}", { error: (e as Error).message })));
  };

  const deleteSession = (s: C2Session) => {
    if (!window.confirm(t('Delete session "{id}" and its task history?', { id: s.id }))) return;
    api
      .c2SessionDelete(s.id)
      .then(() => {
        toast.success(t("Deleted"));
        if (workbench?.id === s.id) setWorkbench(null);
        refresh();
      })
      .catch((e) => toast.error(t("Delete failed: {error}", { error: (e as Error).message })));
  };

  const pruneSessions = () => {
    if (!window.confirm(t("Remove all offline (dead/killed) sessions?"))) return;
    api
      .c2SessionsPrune()
      .then((r) => {
        toast.success(t("Removed {count} sessions", { count: r.removed }));
        refresh();
      })
      .catch((e) => toast.error(t("Operation failed: {error}", { error: (e as Error).message })));
  };

  const activeSessions = sessions.filter((s) => s.status === "active");
  const offlineSessions = sessions.length - activeSessions.length;
  const runningListeners = listeners.filter((l) => l.running);
  const todayStr = new Date().toDateString();
  const todayTasks = recentTasks.filter((x) => new Date(x.createdAt).toDateString() === todayStr).length;
  const todayOK = recentTasks.filter(
    (x) => new Date(x.createdAt).toDateString() === todayStr && x.status === "success",
  ).length;

  const doCreate = () => {
    const port = Number.parseInt(form.port, 10);
    if (!form.name.trim() || !Number.isFinite(port)) {
      toast.error(t("Name and port are required"));
      return;
    }
    api
      .c2CreateListener({
        name: form.name.trim(),
        type: form.type,
        bind_port: port,
        callback_host: form.callback_host.trim() || undefined,
        callback_port: Number.parseInt(form.callback_port, 10) || undefined,
        callback_scheme: form.callback_host.trim() ? form.callback_scheme : undefined,
      })
      .then((l) => api.c2StartListener(l.id))
      .then(() => {
        toast.success(t("Listener created and started"));
        setCreateOpen(false);
        setForm({ name: "", type: "http_beacon", port: "4443", callback_host: "", callback_port: "", callback_scheme: "https" });
        refresh();
      })
      .catch((e) => toast.error(t("Create failed: {error}", { error: (e as Error).message })));
  };

  const toggleListener = (l: C2Listener) => {
    const call = l.running ? api.c2StopListener(l.id) : api.c2StartListener(l.id);
    call
      .then(() => refresh())
      .catch((e) => toast.error(t("Operation failed: {error}", { error: (e as Error).message })));
  };

  const deleteListener = (l: C2Listener) => {
    if (!window.confirm(t('Delete listener "{name}"? Its sessions and tasks are removed too.', { name: l.name })))
      return;
    api
      .c2DeleteListener(l.id)
      .then(() => {
        toast.success(t("Deleted"));
        refresh();
      })
      .catch((e) => toast.error(t("Delete failed: {error}", { error: (e as Error).message })));
  };

  const doGenerate = () => {
    if (!genListener) {
      toast.error(t("Pick a listener first"));
      return;
    }
    setGenBusy(true);
    setGenCmd("");
    api
      .c2Oneliner({ listener_id: genListener, kind: genKind, host: genHost.trim() || undefined })
      .then((r) => setGenCmd(r.oneliner))
      .catch((e) => toast.error(t("Generation failed: {error}", { error: (e as Error).message })))
      .finally(() => setGenBusy(false));
  };

  const copyGen = () => {
    if (!genCmd) return;
    navigator.clipboard
      .writeText(genCmd)
      .then(() => toast.success(t("Copied to clipboard")))
      .catch(() => toast.error(t("Copy failed")));
  };

  const beaconListeners = listeners.filter((l) => l.type !== "tcp_reverse");
  const tcpListeners = listeners.filter((l) => l.type === "tcp_reverse");

  const eventRow = (e: C2Event) => (
    <div key={e.id} className="flex items-start gap-2 rounded px-2 py-1 hover:bg-accent">
      <span className="text-muted-foreground w-32 shrink-0 font-mono text-[11px]">{fmtTime(e.createdAt)}</span>
      <span
        className={cn(
          "w-16 shrink-0 text-xs font-medium",
          e.level === "critical" && "text-red-500",
          e.level === "warn" && "text-amber-500",
          e.level === "info" && "text-sky-500",
        )}
      >
        [{e.category}]
      </span>
      <span className="min-w-0 text-xs break-all whitespace-pre-wrap">{e.message}</span>
    </div>
  );

  return (
    <div className="flex flex-col gap-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm font-medium">
          <CrosshairIcon className="text-muted-foreground size-4" />
          {t("C2 Console")}
          <span className="text-muted-foreground font-normal">
            · {runningListeners.length}/{listeners.length} {t("listeners")} · {activeSessions.length}/
            {sessions.length} {t("online")}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <PlusIcon /> {t("New Listener")}
          </Button>
          <Button variant="ghost" size="icon" className="size-8" onClick={refresh} title={t("Refresh")}>
            <RefreshCwIcon className={cn("size-4", loading && "animate-spin")} />
          </Button>
        </div>
      </div>

      <Tabs defaultValue="dashboard" className="gap-4">
        <TabsList>
          <TabsTrigger value="dashboard">{t("Dashboard")}</TabsTrigger>
          <TabsTrigger value="sessions">
            {t("Sessions")}
            {activeSessions.length > 0 && (
              <span className="ml-1.5 rounded-full bg-emerald-500/15 px-1.5 text-[11px] text-emerald-600 tabular-nums dark:text-emerald-400">
                {activeSessions.length}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="payloads">{t("Payload Generation")}</TabsTrigger>
          <TabsTrigger value="listeners">{t("Listeners")}</TabsTrigger>
          <TabsTrigger value="events">{t("Events")}</TabsTrigger>
        </TabsList>

        {/* ---- dashboard ---- */}
        <TabsContent value="dashboard" className="mt-0 flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard
              icon={<MonitorIcon className="size-5" />}
              value={`${activeSessions.length}`}
              label={t("Online sessions")}
              sub={`${sessions.length} ${t("total")}`}
            />
            <StatCard
              icon={<ActivityIcon className="size-5" />}
              value={`${runningListeners.length}`}
              label={t("Running listeners")}
              sub={`${listeners.length} ${t("total")}`}
            />
            <StatCard
              icon={<ListChecksIcon className="size-5" />}
              value={`${todayTasks}`}
              label={t("Tasks today")}
              sub={`${todayOK} ${t("succeeded")}`}
            />
            <StatCard
              icon={<CpuIcon className="size-5" />}
              value={recentTasks.length ? `${Math.round((todayOK / Math.max(todayTasks, 1)) * 100)}%` : "—"}
              label={t("Today's task success rate")}
            />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardContent className="p-0">
                <div className="border-b px-4 py-2 text-sm font-medium">{t("Latest sessions")}</div>
                <div className="max-h-72 overflow-y-auto p-2">
                  {sessions.length === 0 && (
                    <div className="text-muted-foreground p-4 text-center text-sm">{t("No sessions yet")}</div>
                  )}
                  {sessions.slice(0, 10).map((s) => (
                    <div key={s.id} className="flex items-center gap-2 rounded px-2 py-1.5 text-xs hover:bg-accent">
                      <span className="min-w-0 flex-1 truncate font-mono">
                        {s.username}@{s.hostname}
                      </span>
                      <span className="text-muted-foreground shrink-0 font-mono text-[11px]">{s.internalIp}</span>
                      {statusBadge(s.status)}
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-0">
                <div className="border-b px-4 py-2 text-sm font-medium">{t("Live Events")}</div>
                <div className="max-h-72 overflow-y-auto p-2 font-mono text-xs">
                  {events.length === 0 && (
                    <div className="text-muted-foreground p-4 text-center">{t("No events yet")}</div>
                  )}
                  {events.slice(0, 20).map(eventRow)}
                </div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* ---- sessions ---- */}
        <TabsContent value="sessions" className="mt-0">
          <Card>
            <CardContent className="p-0">
              <div className="flex items-center justify-between border-b px-4 py-2">
                <span className="text-sm font-medium">{t("Sessions")}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs"
                  disabled={offlineSessions === 0}
                  onClick={pruneSessions}
                >
                  <Trash2Icon className="size-3.5" /> {t("Clean offline ({count})", { count: offlineSessions })}
                </Button>
              </div>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("Session")}</TableHead>
                    <TableHead className="w-28">{t("OS / Arch")}</TableHead>
                    <TableHead className="w-32">{t("Internal IP")}</TableHead>
                    <TableHead className="max-w-44">{t("Main business note")}</TableHead>
                    <TableHead className="w-24">{t("Status")}</TableHead>
                    <TableHead className="w-40">{t("Last Check-in")}</TableHead>
                    <TableHead className="w-44 text-right">{t("Actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sessions.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={7} className="text-muted-foreground py-10 text-center text-sm">
                        {loading
                          ? t("Loading…")
                          : t("No sessions — run a payload on the target and it will check in here")}
                      </TableCell>
                    </TableRow>
                  )}
                  {sessions.map((s) => (
                    <TableRow
                      key={s.id}
                      className={s.status === "active" ? "cursor-pointer" : ""}
                      onClick={() => s.status === "active" && setWorkbench(s)}
                    >
                      <TableCell>
                        <div className="font-mono text-sm">
                          {s.username}@{s.hostname}
                          {s.isAdmin && <span className="ml-2 text-xs text-amber-600">admin</span>}
                        </div>
                        <div className="text-muted-foreground font-mono text-[11px]">{s.id}</div>
                      </TableCell>
                      <TableCell className="text-muted-foreground font-mono text-xs">
                        {s.os}/{s.arch}
                      </TableCell>
                      <TableCell className="text-muted-foreground font-mono text-xs">{s.internalIp}</TableCell>
                      <TableCell className="max-w-44 truncate text-xs" title={s.note || undefined}>
                        {s.note || <span className="text-muted-foreground">—</span>}
                      </TableCell>
                      <TableCell>{statusBadge(s.status)}</TableCell>
                      <TableCell className="text-muted-foreground text-xs">{fmtTime(s.lastCheckIn)}</TableCell>
                      <TableCell>
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-7"
                            title={t("Details")}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              openDetail(s);
                            }}
                          >
                            <InfoIcon className="size-3.5" />
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 text-xs"
                            disabled={s.status !== "active"}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setWorkbench(s);
                            }}
                          >
                            <TerminalIcon className="size-3.5" /> {t("Console")}
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="text-destructive size-7"
                            title={t("Kill (tell implant to exit)")}
                            disabled={s.status !== "active"}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              killSession(s);
                            }}
                          >
                            <PowerIcon className="size-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="text-destructive size-7"
                            title={t("Delete")}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              deleteSession(s);
                            }}
                          >
                            <Trash2Icon className="size-3.5" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ---- payload generation ---- */}
        <TabsContent value="payloads" className="mt-0">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardContent className="flex flex-col gap-4 p-4">
                <div className="space-y-1.5">
                  <Label className="text-xs">{t("Listener")}</Label>
                  <Select
                    value={genListener}
                    onValueChange={(v) => {
                      setGenListener(v);
                      const l = listeners.find((x) => x.id === v);
                      if (l && (l.type === "http_beacon" || l.type === "https_beacon")) {
                        setGenKind("curl_http");
                      } else if (l) {
                        setGenKind("bash");
                      }
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder={t("Pick a listener")} />
                    </SelectTrigger>
                    <SelectContent>
                      {listeners.map((l) => (
                        <SelectItem key={l.id} value={l.id}>
                          {l.name} · {l.type} :{l.bindPort}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs">{t("Flavor")}</Label>
                    <Select value={genKind} onValueChange={setGenKind}>
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="curl_http">curl_http</SelectItem>
                        <SelectItem value="bash">bash</SelectItem>
                        <SelectItem value="nc">nc</SelectItem>
                        <SelectItem value="nc_mkfifo">nc_mkfifo</SelectItem>
                        <SelectItem value="python">python</SelectItem>
                        <SelectItem value="perl">perl</SelectItem>
                        <SelectItem value="powershell">powershell</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">{t("Callback Host")}</Label>
                    <Input
                      value={genHost}
                      onChange={(e) => setGenHost(e.target.value)}
                      placeholder={t("auto (listener default)")}
                    />
                  </div>
                </div>
                <Button onClick={doGenerate} disabled={!genListener || genBusy}>
                  {genBusy ? t("Generating…") : t("Generate")}
                </Button>
                <p className="text-muted-foreground text-xs">
                  {t(
                    "Run the generated single line on the (authorized) target; the session appears in the Sessions tab within seconds. curl_http rides the CDN-fronted URL and never exposes this server's IP.",
                  )}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="flex h-full flex-col gap-3 p-4">
                <Label className="text-xs">{t("One-liner")}</Label>
                <div className="bg-muted flex-1 overflow-y-auto rounded p-3 font-mono text-[11px] break-all whitespace-pre-wrap">
                  {genCmd || t("The generated payload appears here…")}
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" onClick={copyGen} disabled={!genCmd}>
                    <CopyIcon /> {t("Copy")}
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
          <p className="text-muted-foreground mt-2 text-xs">
            {t(
              "http_beacon listeners take curl_http; tcp_reverse listeners take the shell flavors (bash/nc/python/perl/powershell).",
            )}
            {beaconListeners.length === 0 && tcpListeners.length === 0 && ` ${t("Create a listener first.")}`}
          </p>
        </TabsContent>

        {/* ---- listeners ---- */}
        <TabsContent value="listeners" className="mt-0">
          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("Listener")}</TableHead>
                    <TableHead className="w-32">{t("Type")}</TableHead>
                    <TableHead className="w-24">{t("Bind")}</TableHead>
                    <TableHead className="w-24">{t("Status")}</TableHead>
                    <TableHead className="w-44 text-right">{t("Actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {listeners.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={5} className="text-muted-foreground py-10 text-center text-sm">
                        {loading ? t("Loading…") : t("No listeners yet — create one to receive callbacks")}
                      </TableCell>
                    </TableRow>
                  )}
                  {listeners.map((l) => (
                    <TableRow key={l.id}>
                      <TableCell>
                        <div className="font-mono text-sm">{l.name}</div>
                        <div className="text-muted-foreground text-xs">
                          {fmtTime(l.createdAt)}
                          {l.lastError ? ` · ${l.lastError}` : ""}
                        </div>
                      </TableCell>
                      <TableCell className="font-mono text-xs">{l.type}</TableCell>
                      <TableCell className="text-muted-foreground font-mono text-xs">:{l.bindPort}</TableCell>
                      <TableCell>{statusBadge(l.running ? "running" : l.status)}</TableCell>
                      <TableCell>
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-7"
                            title={l.running ? t("Stop") : t("Start")}
                            onClick={() => toggleListener(l)}
                          >
                            {l.running ? <SquareIcon className="size-3.5" /> : <PlayIcon className="size-3.5" />}
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="text-destructive size-7"
                            title={t("Delete")}
                            onClick={() => deleteListener(l)}
                          >
                            <Trash2Icon className="size-3.5" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ---- events ---- */}
        <TabsContent value="events" className="mt-0">
          <Card>
            <CardContent className="p-0">
              <div className="border-b px-4 py-2 text-sm font-medium">{t("Live Events")}</div>
              <div className="max-h-[32rem] overflow-y-auto p-2 font-mono text-xs">
                {events.length === 0 && (
                  <div className="text-muted-foreground p-4 text-center">{t("No events yet")}</div>
                )}
                {events.map(eventRow)}
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* New listener dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("New Listener")}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-4">
            <div className="space-y-1.5">
              <Label className="text-xs">{t("Name")}</Label>
              <Input
                autoFocus
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder={t("e.g. lab-http-01")}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs">{t("Type")}</Label>
                <Select value={form.type} onValueChange={(v) => setForm({ ...form, type: v })}>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="http_beacon">http_beacon</SelectItem>
                    <SelectItem value="https_beacon">https_beacon</SelectItem>
                    <SelectItem value="tcp_reverse">tcp_reverse</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">{t("Port (4441-4450)")}</Label>
                <Input
                  type="number"
                  value={form.port}
                  onChange={(e) => setForm({ ...form, port: e.target.value })}
                  min={4441}
                  max={4450}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">{t("Callback Host (https:// domain hides the server IP)")}</Label>
              <Input
                value={form.callback_host}
                onChange={(e) => setForm({ ...form, callback_host: e.target.value })}
                placeholder={t("Required for remote targets; leave empty for localhost")}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs">{t("External port (443 for CDN/tunnel)")}</Label>
                <Input
                  type="number"
                  value={form.callback_port}
                  onChange={(e) => setForm({ ...form, callback_port: e.target.value })}
                  placeholder={t("same as listener port")}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">{t("External scheme")}</Label>
                <Select value={form.callback_scheme} onValueChange={(v) => setForm({ ...form, callback_scheme: v })}>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="https">https</SelectItem>
                    <SelectItem value="http">http</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <p className="text-muted-foreground text-xs">
              {t(
                "http_beacon works through egress firewalls and can sit behind a CDN — fill the callback host as the full https:// URL and the target never sees this server's IP. tcp_reverse gives an interactive shell on the local network (bare IP/domain only).",
              )}
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              {t("Cancel")}
            </Button>
            <Button onClick={doCreate}>{t("Create & Start")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* session detail (note / sleep) */}
      <Sheet open={detailFor !== null} onOpenChange={(o) => !o && setDetailFor(null)}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-y-auto p-0 sm:max-w-md">
          {detailFor && (
            <>
              <SheetHeader className="border-b p-4">
                <SheetTitle className="flex items-center gap-2 truncate font-mono text-sm">
                  <InfoIcon className="size-4 shrink-0" />
                  {detailFor.username}@{detailFor.hostname}
                </SheetTitle>
                <span className="text-muted-foreground flex items-center gap-2 font-mono text-xs">
                  {statusBadge(detailFor.status)} {detailFor.id}
                </span>
              </SheetHeader>
              <div className="flex flex-col gap-4 p-4">
                <div className="grid grid-cols-2 gap-x-4 gap-y-2 font-mono text-xs">
                  <div>
                    <div className="text-muted-foreground">{t("Listener")}</div>
                    <div className="truncate">{detailFor.listenerId}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{t("Implant UUID")}</div>
                    <div className="truncate">{detailFor.implantUuid}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{t("OS / Arch")}</div>
                    <div>
                      {detailFor.os}/{detailFor.arch}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">PID</div>
                    <div>{detailFor.pid || "—"}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{t("Internal IP")}</div>
                    <div>{detailFor.internalIp || "—"}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{t("External IP")}</div>
                    <div>{detailFor.externalIp || "—"}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{t("First Seen")}</div>
                    <div>{fmtTime(detailFor.firstSeenAt)}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{t("Last Check-in")}</div>
                    <div>{fmtTime(detailFor.lastCheckIn)}</div>
                  </div>
                  <div className="col-span-2">
                    <div className="text-muted-foreground">{t("User Agent")}</div>
                    <div className="truncate">{detailFor.userAgent || "—"}</div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs">{t("Main business note")}</Label>
                  <Textarea
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    placeholder={t("What this target mainly runs — e.g. order API, admin panel, CI runner")}
                    className="min-h-20 text-xs"
                  />
                  <div className="flex justify-end">
                    <Button size="sm" variant="outline" onClick={saveNote} disabled={noteSaving}>
                      {noteSaving ? t("Saving…") : t("Save note")}
                    </Button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs">{t("Beacon interval (HTTP sessions)")}</Label>
                  <div className="flex items-end gap-2">
                    <div className="flex-1">
                      <Label className="text-muted-foreground text-[11px]">{t("Sleep (s)")}</Label>
                      <Input type="number" min={1} value={sleepDraft} onChange={(e) => setSleepDraft(e.target.value)} />
                    </div>
                    <div className="flex-1">
                      <Label className="text-muted-foreground text-[11px]">{t("Jitter (%)")}</Label>
                      <Input
                        type="number"
                        min={0}
                        max={100}
                        value={jitterDraft}
                        onChange={(e) => setJitterDraft(e.target.value)}
                      />
                    </div>
                    <Button size="sm" variant="outline" onClick={saveSleep}>
                      {t("Apply")}
                    </Button>
                  </div>
                </div>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>

      {/* session workbench */}
      <Sheet open={workbench !== null} onOpenChange={(o) => !o && setWorkbench(null)}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-3xl">
          {workbench && (
            <>
              <SheetHeader className="border-b p-4">
                <SheetTitle className="flex items-center gap-2 truncate font-mono text-sm">
                  <TerminalIcon className="size-4 shrink-0" />
                  {workbench.username}@{workbench.hostname}
                  <span className="text-muted-foreground text-xs">
                    ({workbench.os}/{workbench.arch} · {workbench.internalIp})
                  </span>
                </SheetTitle>
              </SheetHeader>
              <div className="min-h-0 flex-1">
                <SessionWorkbench session={workbench} />
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
