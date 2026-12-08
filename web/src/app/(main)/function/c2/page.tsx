"use client";

import * as React from "react";
import {
  CopyIcon,
  CrosshairIcon,
  DownloadIcon,
  PlayIcon,
  PlusIcon,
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
import { cn } from "@/lib/utils";
import { api, sseUrl } from "@/lib/api";
import type { C2Event, C2Listener, C2Session, C2Task } from "@/lib/types";
import { intlLocale, t } from "@/i18n";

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
    success: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
    stopped: "bg-muted text-muted-foreground",
    sleeping: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
    queued: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
    sent: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
    running_task: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
    error: "bg-red-500/15 text-red-600 dark:text-red-400",
    failed: "bg-red-500/15 text-red-600 dark:text-red-400",
    dead: "bg-red-500/15 text-red-600 dark:text-red-400",
    cancelled: "bg-muted text-muted-foreground",
  };
  return (
    <Badge variant="secondary" className={cn("font-mono text-[11px]", map[status])}>
      {status}
    </Badge>
  );
}

type ConsoleState = { session: C2Session } | null;

export default function C2Page() {
  const [listeners, setListeners] = React.useState<C2Listener[]>([]);
  const [sessions, setSessions] = React.useState<C2Session[]>([]);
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

  const [onelinerFor, setOnelinerFor] = React.useState<C2Listener | null>(null);
  const [onelinerKind, setOnelinerKind] = React.useState("bash");
  const [onelinerHost, setOnelinerHost] = React.useState("");
  const [onelinerCmd, setOnelinerCmd] = React.useState("");

  const [console_, setConsole] = React.useState<ConsoleState>(null);
  const [tasks, setTasks] = React.useState<C2Task[]>([]);
  const [command, setCommand] = React.useState("");
  const [sending, setSending] = React.useState(false);

  const refresh = React.useCallback(() => {
    api
      .c2Listeners()
      .then((r) => setListeners(r.listeners))
      .catch(() => undefined);
    api
      .c2Sessions()
      .then((r) => setSessions(r.sessions))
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

  // live event feed (SSE) — cookie auth rides along in production
  React.useEffect(() => {
    const es = new EventSource(sseUrl("/api/c2/events/stream"));
    es.onmessage = (ev) => {
      try {
        const e = JSON.parse(ev.data) as C2Event;
        setEvents((cur) => [e, ...cur].slice(0, 200));
      } catch {
        /* keep-alive comments land here */
      }
    };
    return () => es.close();
  }, []);

  // console task polling
  React.useEffect(() => {
    if (!console_) return;
    let stop = false;
    const poll = () => {
      api
        .c2Tasks(console_.session.id, 50)
        .then((r) => !stop && setTasks(r.tasks))
        .catch(() => undefined);
    };
    poll();
    const timer = window.setInterval(poll, REFRESH_MS);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [console_]);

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
        setForm({
          name: "",
          type: "http_beacon",
          port: "4443",
          callback_host: "",
          callback_port: "",
          callback_scheme: "https",
        });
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

  const genOneliner = (l: C2Listener, kind: string, host: string) => {
    api
      .c2Oneliner({ listener_id: l.id, kind, host: host.trim() || undefined })
      .then((r) => {
        setOnelinerCmd(r.oneliner);
        setOnelinerHost(r.host);
      })
      .catch((e) => {
        setOnelinerCmd("");
        toast.error(t("Generation failed: {error}", { error: (e as Error).message }));
      });
  };

  const openOneliner = (l: C2Listener) => {
    const kind = l.type === "http_beacon" || l.type === "https_beacon" ? "curl_http" : "bash";
    setOnelinerFor(l);
    setOnelinerKind(kind);
    setOnelinerHost("");
    setOnelinerCmd("");
    genOneliner(l, kind, "");
  };

  const copyOneliner = () => {
    if (!onelinerCmd) return;
    navigator.clipboard
      .writeText(onelinerCmd)
      .then(() => toast.success(t("Copied to clipboard")))
      .catch(() => toast.error(t("Copy failed")));
  };

  const sendCommand = () => {
    if (!console_ || !command.trim()) return;
    setSending(true);
    api
      .c2CreateTask({
        session_id: console_.session.id,
        task_type: "exec",
        payload: { command: command.trim(), timeout_seconds: 90 },
      })
      .then(() => {
        setCommand("");
        return api.c2Tasks(console_.session.id, 50).then((r) => setTasks(r.tasks));
      })
      .catch((e) => toast.error(t("Send failed: {error}", { error: (e as Error).message })))
      .finally(() => setSending(false));
  };

  const activeSessions = sessions.filter((s) => s.status === "active").length;

  return (
    <div className="flex flex-col gap-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm font-medium">
          <CrosshairIcon className="text-muted-foreground size-4" />
          {t("C2 Console")}
          <span className="text-muted-foreground font-normal">
            · {listeners.filter((l) => l.running).length}/{listeners.length} {t("listeners")} · {activeSessions}/
            {sessions.length} {t("online")}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <PlusIcon /> {t("New Listener")}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            onClick={refresh}
            title={t("Refresh")}
          >
            <RefreshCwIcon className={cn("size-4", loading && "animate-spin")} />
          </Button>
        </div>
      </div>

      {/* Listeners */}
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Listener")}</TableHead>
                <TableHead className="w-32">{t("Type")}</TableHead>
                <TableHead className="w-24">{t("Bind")}</TableHead>
                <TableHead className="w-24">{t("Status")}</TableHead>
                <TableHead className="w-64">{t("One-liner")}</TableHead>
                <TableHead className="w-40 text-right">{t("Actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {listeners.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="text-muted-foreground py-10 text-center text-sm">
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
                    <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => openOneliner(l)}>
                      <TerminalIcon className="size-3.5" /> {t("Generate payload")}
                    </Button>
                  </TableCell>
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

      {/* Sessions */}
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Session")}</TableHead>
                <TableHead className="w-28">{t("OS / Arch")}</TableHead>
                <TableHead className="w-32">{t("Internal IP")}</TableHead>
                <TableHead className="w-24">{t("Status")}</TableHead>
                <TableHead className="w-40">{t("Last Check-in")}</TableHead>
                <TableHead className="w-24 text-right">{t("Console")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sessions.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="text-muted-foreground py-10 text-center text-sm">
                    {loading ? t("Loading…") : t("No sessions — run a payload on the target and it will check in here")}
                  </TableCell>
                </TableRow>
              )}
              {sessions.map((s) => (
                <TableRow key={s.id}>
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
                  <TableCell>{statusBadge(s.status)}</TableCell>
                  <TableCell className="text-muted-foreground text-xs">{fmtTime(s.lastCheckIn)}</TableCell>
                  <TableCell>
                    <div className="flex justify-end">
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs"
                        disabled={s.status !== "active"}
                        onClick={() => setConsole({ session: s })}
                      >
                        <TerminalIcon className="size-3.5" /> {t("Console")}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Events */}
      <Card>
        <CardContent className="p-0">
          <div className="border-b px-4 py-2 text-sm font-medium">{t("Live Events")}</div>
          <div className="max-h-72 overflow-y-auto p-2 font-mono text-xs">
            {events.length === 0 && (
              <div className="text-muted-foreground p-4 text-center">{t("No events yet")}</div>
            )}
            {events.map((e) => (
              <div key={e.id} className="flex items-start gap-2 rounded px-2 py-1 hover:bg-accent">
                <span className="text-muted-foreground w-32 shrink-0">{fmtTime(e.createdAt)}</span>
                <span
                  className={cn(
                    "w-16 shrink-0 font-medium",
                    e.level === "critical" && "text-red-500",
                    e.level === "warn" && "text-amber-500",
                    e.level === "info" && "text-sky-500",
                  )}
                >
                  [{e.category}]
                </span>
                <span className="min-w-0 break-all">{e.message}</span>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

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
              <Label className="text-xs">{t("Callback Host (public IP or domain the target can reach)")}</Label>
              <Input
                value={form.callback_host}
                onChange={(e) => setForm({ ...form, callback_host: e.target.value })}
                placeholder={t("Required for remote targets; leave empty for localhost")}
              />
            </div>
            {form.callback_host.trim() !== "" && (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs">{t("Public Port (behind CDN/tunnel, e.g. 443)")}</Label>
                  <Input
                    type="number"
                    value={form.callback_port}
                    onChange={(e) => setForm({ ...form, callback_port: e.target.value })}
                    placeholder={t("same as bind port")}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">{t("Public Scheme")}</Label>
                  <Select
                    value={form.callback_scheme}
                    onValueChange={(v) => setForm({ ...form, callback_scheme: v })}
                  >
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
            )}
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

      {/* One-liner dialog */}
      <Dialog open={onelinerFor !== null} onOpenChange={(o) => !o && setOnelinerFor(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {t("Payload — {name}", { name: onelinerFor?.name ?? "" })}
            </DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs">{t("Flavor")}</Label>
                <Select
                  value={onelinerKind}
                  onValueChange={(v) => {
                    setOnelinerKind(v);
                    if (onelinerFor) genOneliner(onelinerFor, v, onelinerHost);
                  }}
                >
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
                  value={onelinerHost}
                  onChange={(e) => setOnelinerHost(e.target.value)}
                  onBlur={() => onelinerFor && genOneliner(onelinerFor, onelinerKind, onelinerHost)}
                  placeholder={t("auto")}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">{t("One-liner")}</Label>
              <div className="bg-muted max-h-48 overflow-y-auto rounded p-3 font-mono text-[11px] break-all">
                {onelinerCmd || t("…")}
              </div>
            </div>
            <p className="text-muted-foreground text-xs">
              {t("Run this single line on the (authorized) target; the session appears below within seconds.")}
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={copyOneliner} disabled={!onelinerCmd}>
              <CopyIcon /> {t("Copy")}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                if (!onelinerFor) return;
                setConsole(null);
                setOnelinerFor(null);
              }}
            >
              {t("Close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Session console */}
      <Sheet open={console_ !== null} onOpenChange={(o) => !o && setConsole(null)}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-2xl">
          {console_ && (
            <>
              <SheetHeader className="border-b p-4">
                <SheetTitle className="flex items-center gap-2 truncate font-mono text-sm">
                  <TerminalIcon className="size-4 shrink-0" />
                  {console_.session.username}@{console_.session.hostname}
                  <span className="text-muted-foreground text-xs">
                    ({console_.session.os}/{console_.session.arch} · {console_.session.internalIp})
                  </span>
                </SheetTitle>
              </SheetHeader>
              <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto p-3">
                <div className="flex flex-col gap-2">
                  {tasks.length === 0 && (
                    <div className="text-muted-foreground p-6 text-center text-sm">
                      {t("No tasks yet — type a command below")}
                    </div>
                  )}
                  {tasks.map((task) => (
                    <div key={task.id} className="rounded border p-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono">
                          $ {String(task.payload?.command ?? task.taskType)}
                        </span>
                        <div className="flex items-center gap-2">
                          {task.taskType === "download" && task.status === "success" && (
                            <a
                              href={`/api/c2/tasks/${encodeURIComponent(task.id)}/download`}
                              target="_blank"
                              rel="noreferrer"
                              className="text-muted-foreground hover:text-foreground"
                              title={t("Download")}
                            >
                              <DownloadIcon className="size-3.5" />
                            </a>
                          )}
                          {statusBadge(task.status)}
                        </div>
                      </div>
                      {(task.resultText || task.error) && (
                        <pre className="bg-muted mt-2 max-h-64 overflow-auto rounded p-2 font-mono text-[11px] whitespace-pre-wrap">
                          {task.error || task.resultText}
                        </pre>
                      )}
                      <div className="text-muted-foreground mt-1 font-mono text-[10px]">
                        {fmtTime(task.createdAt)}
                        {task.durationMs ? ` · ${task.durationMs}ms` : ""}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-2 border-t p-3">
                <Input
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && !sending && sendCommand()}
                  placeholder={t("Command to run on the session…")}
                  className="font-mono text-xs"
                  spellCheck={false}
                />
                <Button size="sm" onClick={sendCommand} disabled={!command.trim() || sending}>
                  {sending ? t("Sending…") : t("Run")}
                </Button>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
