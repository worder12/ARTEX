"use client";

// C2 console — VShell-style operator layout:
//   top toolbar    compact stats + listener/payload/notify controls
//   left sidebar   session list (online/offline groups), click opens a tab
//   main area      one tab per open session (kept mounted → state survives
//                  switching), welcome panel when nothing is open
//   bottom bar     latest event, expandable to the full live feed; clicking a
//                  session event jumps to that session's tab

import * as React from "react";
import {
  ActivityIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CopyIcon,
  CrosshairIcon,
  InfoIcon,
  ListIcon,
  MonitorSmartphoneIcon,
  PlayIcon,
  PlusIcon,
  PowerIcon,
  RefreshCwIcon,
  SquareIcon,
  TerminalIcon,
  Trash2Icon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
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
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { api, sseUrl } from "@/lib/api";
import type { C2Event, C2Listener, C2Session } from "@/lib/types";
import { intlLocale, t } from "@/i18n";

import { SessionWorkbench } from "./_components/session-workbench";

const REFRESH_MS = 5000;
const SOUND_KEY = "artex.c2.sound";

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
    error: "bg-red-500/15 text-red-600 dark:text-red-400",
    failed: "bg-red-500/15 text-red-600 dark:text-red-400",
    dead: "bg-red-500/15 text-red-600 dark:text-red-400",
    killed: "bg-red-500/15 text-red-600 dark:text-red-400",
    cancelled: "bg-muted text-muted-foreground",
  };
  return (
    <Badge variant="secondary" className={cn("font-mono text-[11px]", map[status])}>
      {status}
    </Badge>
  );
}

function beep() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.connect(g);
    g.connect(ctx.destination);
    o.frequency.value = 880;
    g.gain.value = 0.07;
    o.start();
    o.stop(ctx.currentTime + 0.18);
  } catch {
    /* autoplay policy etc. — best-effort */
  }
}

export default function C2Page() {
  const [listeners, setListeners] = React.useState<C2Listener[]>([]);
  const [sessions, setSessions] = React.useState<C2Session[]>([]);
  const [events, setEvents] = React.useState<C2Event[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [soundOn, setSoundOn] = React.useState(false);

  // open session tabs — all stay mounted so terminal/file state survives
  const [openTabs, setOpenTabs] = React.useState<string[]>([]);
  const [activeTab, setActiveTab] = React.useState("");

  const [createOpen, setCreateOpen] = React.useState(false);
  const [listenersOpen, setListenersOpen] = React.useState(false);
  const [payloadOpen, setPayloadOpen] = React.useState(false);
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

  // session detail (note / sleep)
  const [detailFor, setDetailFor] = React.useState<C2Session | null>(null);
  const [noteDraft, setNoteDraft] = React.useState("");
  const [noteSaving, setNoteSaving] = React.useState(false);
  const [sleepDraft, setSleepDraft] = React.useState("5");
  const [jitterDraft, setJitterDraft] = React.useState("0");

  const [eventsOpen, setEventsOpen] = React.useState(false);
  const seenIds = React.useRef<Set<string>>(new Set());
  const [flashIds, setFlashIds] = React.useState<Set<string>>(new Set());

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
    setSoundOn(localStorage.getItem(SOUND_KEY) === "1");
    refresh();
    api
      .c2Events(50)
      .then((r) => setEvents(r.events ?? []))
      .catch(() => undefined)
      .finally(() => setLoading(false));
    const timer = window.setInterval(refresh, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  // SSE feed + new-session notify (sound + desktop notification)
  React.useEffect(() => {
    const es = new EventSource(sseUrl("/api/c2/events/stream"));
    es.onmessage = (ev) => {
      let e: C2Event;
      try {
        e = JSON.parse(ev.data) as C2Event;
      } catch {
        return; // keep-alive comments land here
      }
      setEvents((cur) => [e, ...cur].slice(0, 300));
      if (e.level === "critical" && e.category === "session" && e.sessionId) {
        if (localStorage.getItem(SOUND_KEY) === "1") beep();
        try {
          if (typeof Notification !== "undefined" && Notification.permission === "granted") {
            new Notification(t("C2 session online"), { body: e.message });
          }
        } catch {
          /* notifications unavailable */
        }
      }
    };
    return () => es.close();
  }, []);

  // flash freshly-appeared sessions in the sidebar
  React.useEffect(() => {
    const fresh = sessions.filter((s) => !seenIds.current.has(s.id));
    if (fresh.length === 0) return;
    for (const s of sessions) seenIds.current.add(s.id);
    const ids = new Set(fresh.map((s) => s.id));
    setFlashIds((cur) => new Set([...cur, ...ids]));
    const timer = window.setTimeout(() => {
      setFlashIds((cur) => {
        const next = new Set(cur);
        for (const id of ids) next.delete(id);
        return next;
      });
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [sessions]);

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    localStorage.setItem(SOUND_KEY, next ? "1" : "0");
    if (next) {
      beep();
      try {
        if (typeof Notification !== "undefined" && Notification.permission === "default") {
          void Notification.requestPermission();
        }
      } catch {
        /* unavailable */
      }
    }
  };

  // ---- session ops ----

  const openTab = (id: string) => {
    setOpenTabs((cur) => (cur.includes(id) ? cur : [...cur, id]));
    setActiveTab(id);
  };

  const closeTab = (id: string) => {
    setOpenTabs((cur) => cur.filter((x) => x !== id));
    setActiveTab((cur) => (cur === id ? "" : cur));
  };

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
        closeTab(s.id);
        seenIds.current.delete(s.id);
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

  // ---- listener ops ----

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
    if (!window.confirm(t('Delete listener "{name}"? Its sessions and tasks are removed too.', { name: l.name }))) return;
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

  const activeSessions = sessions.filter((s) => s.status === "active");
  const offlineSessions = sessions.filter((s) => s.status !== "active");
  const runningListeners = listeners.filter((l) => l.running);
  const byId = React.useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);

  const sidebarItem = (s: C2Session) => {
    const isActive = activeTab === s.id;
    return (
      <div
        key={s.id}
        className={cn(
          "group flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 hover:bg-accent",
          isActive && "bg-accent",
          flashIds.has(s.id) && "animate-pulse",
        )}
        onClick={() => openTab(s.id)}
        title={s.note || s.id}
      >
        <MonitorSmartphoneIcon
          className={cn("size-3.5 shrink-0", s.status === "active" ? "text-emerald-500" : "text-muted-foreground")}
        />
        <div className="min-w-0 flex-1">
          <div className="truncate font-mono text-xs">
            {s.username}@{s.hostname}
          </div>
          <div className="text-muted-foreground truncate font-mono text-[10px]">
            {s.internalIp} · {fmtTime(s.lastCheckIn)}
          </div>
        </div>
        <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground"
            title={t("Details")}
            onClick={(ev) => {
              ev.stopPropagation();
              openDetail(s);
            }}
          >
            <InfoIcon className="size-3.5" />
          </button>
          {s.status === "active" && (
            <button
              type="button"
              className="text-muted-foreground hover:text-red-500"
              title={t("Kill (tell implant to exit)")}
              onClick={(ev) => {
                ev.stopPropagation();
                killSession(s);
              }}
            >
              <PowerIcon className="size-3.5" />
            </button>
          )}
          <button
            type="button"
            className="text-muted-foreground hover:text-red-500"
            title={t("Delete")}
            onClick={(ev) => {
              ev.stopPropagation();
              deleteSession(s);
            }}
          >
            <Trash2Icon className="size-3.5" />
          </button>
        </div>
      </div>
    );
  };

  const eventRow = (e: C2Event, compact = false) => (
    <div
      key={e.id}
      className={cn(
        "flex items-start gap-2 rounded px-2 py-1 hover:bg-accent",
        e.sessionId && byId.has(e.sessionId) && "cursor-pointer",
      )}
      onClick={() => {
        if (compact) setEventsOpen(true);
        if (e.sessionId && byId.has(e.sessionId)) openTab(e.sessionId);
      }}
    >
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

  const latestEvent = events[0];

  return (
    <div className="flex h-[calc(100vh-10rem)] min-h-[540px] flex-col gap-3">
      {/* ---- toolbar ---- */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3 text-sm font-medium">
          <CrosshairIcon className="text-muted-foreground size-4" />
          {t("C2 Console")}
          <span className="text-muted-foreground font-normal text-xs tabular-nums">
            {t("Online")} {activeSessions.length} · {t("listeners")} {runningListeners.length}/{listeners.length} ·{" "}
            {t("open tabs")} {openTabs.length}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setPayloadOpen(true)}>
            <TerminalIcon className="size-3.5" /> {t("Generate payload")}
          </Button>
          <Button variant="outline" size="sm" onClick={() => setListenersOpen(true)}>
            <ListIcon className="size-3.5" /> {t("Listeners")}
          </Button>
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <PlusIcon /> {t("New Listener")}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            onClick={toggleSound}
            title={soundOn ? t("Mute new-session alerts") : t("Enable new-session alerts")}
          >
            {soundOn ? <Volume2Icon className="size-4" /> : <VolumeXIcon className="size-4" />}
          </Button>
          <Button variant="ghost" size="icon" className="size-8" onClick={refresh} title={t("Refresh")}>
            <RefreshCwIcon className={cn("size-4", loading && "animate-spin")} />
          </Button>
        </div>
      </div>

      {/* ---- body: sidebar + workspace ---- */}
      <div className="flex min-h-0 flex-1 gap-3">
        {/* sidebar */}
        <Card className="flex w-64 shrink-0 flex-col">
          <CardContent className="flex min-h-0 flex-1 flex-col p-0">
            <div className="flex items-center justify-between border-b px-3 py-2">
              <span className="text-xs font-medium">
                {t("Online")} ({activeSessions.length})
              </span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-1">
              {activeSessions.length === 0 && (
                <div className="text-muted-foreground p-3 text-center text-xs">
                  {loading ? t("Loading…") : t("No sessions — run a payload on the target and it will check in here")}
                </div>
              )}
              {activeSessions.map(sidebarItem)}
            </div>
            <div className="flex items-center justify-between border-b border-t px-3 py-2">
              <span className="text-xs font-medium">
                {t("Offline")} ({offlineSessions.length})
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-1.5 text-[11px]"
                disabled={offlineSessions.length === 0}
                onClick={pruneSessions}
              >
                <Trash2Icon className="size-3" /> {t("Clean")}
              </Button>
            </div>
            <div className="max-h-52 overflow-y-auto p-1">{offlineSessions.map(sidebarItem)}</div>
          </CardContent>
        </Card>

        {/* workspace */}
        <Card className="flex min-w-0 flex-1 flex-col">
          <CardContent className="flex min-h-0 flex-1 flex-col p-0">
            {openTabs.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                <ActivityIcon className="text-muted-foreground size-10" />
                <p className="text-muted-foreground max-w-md text-sm">
                  {t(
                    "Pick a session on the left to open its workbench (terminal / files / processes). Several sessions can be open at once — each keeps its own state.",
                  )}
                </p>
                <Button variant="outline" size="sm" onClick={() => setPayloadOpen(true)}>
                  <TerminalIcon className="size-3.5" /> {t("Generate payload")}
                </Button>
              </div>
            ) : (
              <>
                <div className="flex items-stretch overflow-x-auto border-b">
                  {openTabs.map((id) => {
                    const s = byId.get(id);
                    if (!s) return null;
                    const isActive = activeTab === id;
                    return (
                      <button
                        type="button"
                        key={id}
                        onClick={() => setActiveTab(id)}
                        className={cn(
                          "flex shrink-0 items-center gap-2 border-r px-3 py-2 font-mono text-xs",
                          isActive ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/50",
                        )}
                      >
                        <span
                          className={cn(
                            "size-1.5 rounded-full",
                            s.status === "active" ? "bg-emerald-500" : "bg-red-500",
                          )}
                        />
                        {s.username}@{s.hostname}
                        <span
                          className="hover:bg-accent rounded p-0.5 hover:text-foreground"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            closeTab(id);
                          }}
                        >
                          <XIcon className="size-3" />
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="min-h-0 flex-1">
                  {openTabs.map((id) => {
                    const s = byId.get(id);
                    if (!s) return null;
                    return (
                      <div key={id} className="h-full" hidden={activeTab !== id}>
                        <SessionWorkbench session={s} />
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* ---- bottom event bar ---- */}
      <Card className="shrink-0">
        <CardContent className="p-0">
          <div
            className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-xs hover:bg-accent"
            onClick={() => setEventsOpen((o) => !o)}
          >
            <span className="text-muted-foreground shrink-0 font-medium">{t("Events")}</span>
            {latestEvent ? (
              <>
                <span
                  className={cn(
                    "shrink-0 font-mono",
                    latestEvent.level === "critical" && "text-red-500",
                    latestEvent.level === "warn" && "text-amber-500",
                    latestEvent.level === "info" && "text-sky-500",
                  )}
                >
                  [{latestEvent.category}]
                </span>
                <span className="text-muted-foreground min-w-0 flex-1 truncate font-mono">{latestEvent.message}</span>
                <span className="text-muted-foreground shrink-0 font-mono text-[10px]">
                  {fmtTime(latestEvent.createdAt)}
                </span>
              </>
            ) : (
              <span className="text-muted-foreground">{t("No events yet")}</span>
            )}
            {eventsOpen ? <ChevronDownIcon className="size-3.5" /> : <ChevronUpIcon className="size-3.5" />}
          </div>
          {eventsOpen && (
            <div className="max-h-56 overflow-y-auto border-t p-1 font-mono text-xs">
              {events.length === 0 && (
                <div className="text-muted-foreground p-3 text-center">{t("No events yet")}</div>
              )}
              {events.map((e) => eventRow(e))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* ---- new listener dialog ---- */}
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

      {/* ---- listeners management dialog ---- */}
      <Dialog open={listenersOpen} onOpenChange={setListenersOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("Listeners")}</DialogTitle>
          </DialogHeader>
          <div className="max-h-[60vh] overflow-y-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-muted-foreground border-b text-left">
                  <th className="py-2 pr-2 font-medium">{t("Listener")}</th>
                  <th className="w-28 py-2 pr-2 font-medium">{t("Type")}</th>
                  <th className="w-20 py-2 pr-2 font-medium">{t("Bind")}</th>
                  <th className="w-24 py-2 pr-2 font-medium">{t("Status")}</th>
                  <th className="w-24 py-2 text-right font-medium">{t("Actions")}</th>
                </tr>
              </thead>
              <tbody>
                {listeners.length === 0 && (
                  <tr>
                    <td colSpan={5} className="text-muted-foreground py-8 text-center">
                      {t("No listeners yet — create one to receive callbacks")}
                    </td>
                  </tr>
                )}
                {listeners.map((l) => (
                  <tr key={l.id} className="border-b last:border-0">
                    <td className="py-2 pr-2 font-mono">
                      {l.name}
                      {l.lastError ? (
                        <div className="text-muted-foreground truncate text-[10px]">{l.lastError}</div>
                      ) : null}
                    </td>
                    <td className="py-2 pr-2 font-mono">{l.type}</td>
                    <td className="text-muted-foreground py-2 pr-2 font-mono">:{l.bindPort}</td>
                    <td className="py-2 pr-2">{statusBadge(l.running ? "running" : l.status)}</td>
                    <td className="py-2">
                      <div className="flex justify-end gap-1">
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
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </DialogContent>
      </Dialog>

      {/* ---- payload generation dialog ---- */}
      <Dialog open={payloadOpen} onOpenChange={setPayloadOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("Payload Generation")}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3">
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
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">{t("Callback Host")}</Label>
              <Input
                value={genHost}
                onChange={(e) => setGenHost(e.target.value)}
                placeholder={t("auto (listener default)")}
              />
            </div>
            <Button onClick={doGenerate} disabled={!genListener || genBusy}>
              {genBusy ? t("Generating…") : t("Generate")}
            </Button>
            <div className="space-y-1.5">
              <Label className="text-xs">{t("One-liner")}</Label>
              <div className="bg-muted max-h-56 overflow-y-auto rounded p-3 font-mono text-[11px] break-all whitespace-pre-wrap">
                {genCmd || t("The generated payload appears here…")}
              </div>
            </div>
            <p className="text-muted-foreground text-xs">
              {t(
                "Run the generated single line on the (authorized) target; the session appears on the left within seconds. curl_http rides the CDN-fronted URL and never exposes this server's IP.",
              )}
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={copyGen} disabled={!genCmd}>
              <CopyIcon /> {t("Copy")}
            </Button>
            <Button variant="outline" onClick={() => setPayloadOpen(false)}>
              {t("Close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ---- session detail sheet ---- */}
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
    </div>
  );
}
