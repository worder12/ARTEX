"use client";

// Session workbench: one live C2 session, three inner tabs — terminal
// (task history + command input), files (remote browser: list/download/
// upload/delete) and processes (ps table). File and process actions are
// synchronous task round-trips: one beacon cycle each (~5s default sleep),
// so every action shows a pending state.

import * as React from "react";
import {
  ChevronRightIcon,
  DownloadIcon,
  FolderIcon,
  FileIcon,
  RefreshCwIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { api } from "@/lib/api";
import type { C2DirEntry, C2ProcessRow, C2Session, C2Task } from "@/lib/types";
import { intlLocale, t } from "@/i18n";

function fmtTime(v: number | string | undefined): string {
  if (!v) return "—";
  const d = typeof v === "number" ? new Date(v * 1000) : new Date(v);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(intlLocale, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function statusBadge(status: string) {
  const map: Record<string, string> = {
    success: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
    queued: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
    sent: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
    failed: "bg-red-500/15 text-red-600 dark:text-red-400",
    cancelled: "bg-muted text-muted-foreground",
  };
  return (
    <Badge variant="secondary" className={cn("font-mono text-[11px]", map[status])}>
      {status}
    </Badge>
  );
}

export function SessionWorkbench({ session }: { session: C2Session }) {
  // terminal state
  const [tasks, setTasks] = React.useState<C2Task[]>([]);
  const [command, setCommand] = React.useState("");
  const [sending, setSending] = React.useState(false);

  // file browser state
  const [fpath, setFpath] = React.useState("/");
  const [fpathInput, setFpathInput] = React.useState("/");
  const [entries, setEntries] = React.useState<C2DirEntry[] | null>(null);
  const [fBusy, setFBusy] = React.useState(false);
  const uploadRef = React.useRef<HTMLInputElement>(null);

  // process state
  const [procs, setProcs] = React.useState<C2ProcessRow[] | null>(null);
  const [pBusy, setPBusy] = React.useState(false);

  const loadTasks = React.useCallback(() => {
    api
      .c2Tasks(session.id, 50)
      .then((r) => setTasks(r.tasks))
      .catch(() => undefined);
  }, [session.id]);

  React.useEffect(() => {
    loadTasks();
    const timer = window.setInterval(loadTasks, 5000);
    return () => window.clearInterval(timer);
  }, [loadTasks]);

  const loadDir = React.useCallback(
    (p: string) => {
      setFBusy(true);
      api
        .c2SessionFiles(session.id, p)
        .then((r) => {
          setEntries(r.entries);
          setFpath(r.path || p);
          setFpathInput(r.path || p);
        })
        .catch((e) => toast.error(t("Listing failed: {error}", { error: (e as Error).message })))
        .finally(() => setFBusy(false));
    },
    [session.id],
  );

  const loadProcs = React.useCallback(() => {
    setPBusy(true);
    api
      .c2SessionProcesses(session.id)
      .then((r) => setProcs(r.processes))
      .catch((e) => toast.error(t("Process list failed: {error}", { error: (e as Error).message })))
      .finally(() => setPBusy(false));
  }, [session.id]);

  const sendCommand = () => {
    if (!command.trim()) return;
    setSending(true);
    api
      .c2CreateTask({
        session_id: session.id,
        task_type: "exec",
        payload: { command: command.trim(), timeout_seconds: 90 },
      })
      .then(() => {
        setCommand("");
        loadTasks();
      })
      .catch((e) => toast.error(t("Send failed: {error}", { error: (e as Error).message })))
      .finally(() => setSending(false));
  };

  const downloadFile = (name: string) => {
    const full = fpath.replace(/\/$/, "") + "/" + name;
    setFBusy(true);
    api
      .c2SessionDownload(session.id, full)
      .catch((e) => toast.error(t("Download failed: {error}", { error: (e as Error).message })))
      .finally(() => setFBusy(false));
  };

  const deleteFile = (e: C2DirEntry) => {
    if (e.dir) {
      toast.error(t("Directory deletion is not supported (single files only)"));
      return;
    }
    if (!window.confirm(t('Delete file "{name}" on the target?', { name: e.name }))) return;
    const full = fpath.replace(/\/$/, "") + "/" + e.name;
    setFBusy(true);
    api
      .c2SessionDeleteFile(session.id, full)
      .then(() => {
        toast.success(t("Deleted"));
        loadDir(fpath);
      })
      .catch((err) => toast.error(t("Delete failed: {error}", { error: (err as Error).message })))
      .finally(() => setFBusy(false));
  };

  const doUpload = (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    if (f.size > 512 * 1024) {
      toast.error(t("File exceeds 512 KiB (use larger-file tooling for big transfers)"));
      if (uploadRef.current) uploadRef.current.value = "";
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const b64 = (reader.result as string).split(",")[1] ?? "";
      const target = fpath.replace(/\/$/, "") + "/" + f.name;
      setFBusy(true);
      api
        .c2SessionUpload(session.id, target, b64)
        .then(() => {
          toast.success(t("Uploaded {name}", { name: f.name }));
          loadDir(fpath);
        })
        .catch((e) => toast.error(t("Upload failed: {error}", { error: (e as Error).message })))
        .finally(() => setFBusy(false));
    };
    reader.readAsDataURL(f);
    if (uploadRef.current) uploadRef.current.value = "";
  };

  const crumbs = React.useMemo(() => {
    const parts = fpath.split("/").filter(Boolean);
    const acc = [{ name: "/", path: "/" }];
    let cur = "";
    for (const p of parts) {
      cur += "/" + p;
      acc.push({ name: p, path: cur });
    }
    return acc;
  }, [fpath]);

  const dirEntries = React.useMemo(
    () => (entries ?? []).slice().sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1)),
    [entries],
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <Tabs defaultValue="terminal" className="flex h-full min-h-0 flex-col gap-3">
        <TabsList className="w-fit">
          <TabsTrigger value="terminal">{t("Terminal")}</TabsTrigger>
          <TabsTrigger value="files" onClick={() => entries === null && !fBusy && loadDir(fpath)}>
            {t("Files")}
          </TabsTrigger>
          <TabsTrigger value="processes" onClick={() => procs === null && !pBusy && loadProcs()}>
            {t("Processes")}
          </TabsTrigger>
        </TabsList>

        {/* ---- terminal ---- */}
        <TabsContent value="terminal" className="mt-0 flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto p-1">
            <div className="flex flex-col gap-2">
              {tasks.length === 0 && (
                <div className="text-muted-foreground p-6 text-center text-sm">
                  {t("No tasks yet — type a command below")}
                </div>
              )}
              {tasks.map((task) => (
                <div key={task.id} className="rounded border p-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono">$ {String(task.payload?.command ?? task.taskType)}</span>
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
        </TabsContent>

        {/* ---- files ---- */}
        <TabsContent value="files" className="mt-0 flex min-h-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-1 text-sm">
              {crumbs.map((c, i) => (
                <React.Fragment key={c.path}>
                  {i > 0 && <ChevronRightIcon className="text-muted-foreground size-3 shrink-0" />}
                  <button
                    type="button"
                    onClick={() => loadDir(c.path)}
                    className={cn(
                      "max-w-[140px] truncate rounded px-1 py-0.5 hover:bg-accent font-mono text-xs",
                      i === crumbs.length - 1 ? "text-foreground font-medium" : "text-muted-foreground",
                    )}
                  >
                    {c.name}
                  </button>
                </React.Fragment>
              ))}
            </div>
            <Input
              value={fpathInput}
              onChange={(e) => setFpathInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && loadDir(fpathInput)}
              className="h-8 w-64 font-mono text-xs"
              spellCheck={false}
            />
            <Button variant="outline" size="sm" className="h-8" onClick={() => loadDir(fpath)} disabled={fBusy}>
              <RefreshCwIcon className={cn("size-3.5", fBusy && "animate-spin")} /> {t("Refresh")}
            </Button>
            <Button variant="outline" size="sm" className="h-8" onClick={() => uploadRef.current?.click()} disabled={fBusy}>
              <UploadIcon className="size-3.5" /> {t("Upload")}
            </Button>
            <input
              ref={uploadRef}
              type="file"
              className="hidden"
              onChange={(e) => doUpload(e.target.files)}
            />
          </div>
          {fBusy && (
            <div className="text-muted-foreground px-1 text-xs animate-pulse">
              {t("Waiting for the target to answer (one beacon cycle, ~5s)…")}
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto rounded border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("Name")}</TableHead>
                  <TableHead className="w-24 text-right">{t("Size")}</TableHead>
                  <TableHead className="w-36">{t("Modified")}</TableHead>
                  <TableHead className="w-24 text-right">{t("Actions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries === null && !fBusy && (
                  <TableRow>
                    <TableCell colSpan={4} className="text-muted-foreground py-8 text-center text-sm">
                      {t("Open a directory to list the target's files")}
                    </TableCell>
                  </TableRow>
                )}
                {dirEntries.length === 0 && entries !== null && !fBusy && (
                  <TableRow>
                    <TableCell colSpan={4} className="text-muted-foreground py-8 text-center text-sm">
                      {t("Empty directory")}
                    </TableCell>
                  </TableRow>
                )}
                {dirEntries.map((e) => (
                  <TableRow key={e.name}>
                    <TableCell>
                      <button
                        type="button"
                        onClick={() => (e.dir ? loadDir(fpath.replace(/\/$/, "") + "/" + e.name) : undefined)}
                        className="flex items-center gap-2 text-left hover:underline"
                      >
                        {e.dir ? (
                          <FolderIcon className="size-4 shrink-0 text-blue-500" />
                        ) : (
                          <FileIcon className="text-muted-foreground size-4 shrink-0" />
                        )}
                        <span className="truncate font-mono text-sm">{e.name}</span>
                      </button>
                    </TableCell>
                    <TableCell className="text-muted-foreground text-right font-mono text-xs">
                      {e.dir ? "—" : fmtSize(e.size)}
                    </TableCell>
                    <TableCell className="text-muted-foreground text-xs">{fmtTime(e.mtime)}</TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-1">
                        {!e.dir && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-7"
                            title={t("Download")}
                            disabled={fBusy}
                            onClick={() => downloadFile(e.name)}
                          >
                            <DownloadIcon className="size-3.5" />
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="icon"
                          className="text-destructive size-7"
                          title={t("Delete")}
                          disabled={fBusy}
                          onClick={() => deleteFile(e)}
                        >
                          <Trash2Icon className="size-3.5" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <p className="text-muted-foreground text-[11px]">
            {t("Browse / download / upload (≤512 KiB) / delete single files. Every action is one command round-trip on the target.")}
          </p>
        </TabsContent>

        {/* ---- processes ---- */}
        <TabsContent value="processes" className="mt-0 flex min-h-0 flex-1 flex-col gap-2">
          <div className="flex items-center justify-between">
            <p className="text-muted-foreground text-xs">{procs ? `${procs.length} ${t("processes")}` : ""}</p>
            <Button variant="outline" size="sm" className="h-8" onClick={loadProcs} disabled={pBusy}>
              <RefreshCwIcon className={cn("size-3.5", pBusy && "animate-spin")} /> {t("Refresh")}
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto rounded border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-32">{t("User")}</TableHead>
                  <TableHead className="w-20">{t("PID")}</TableHead>
                  <TableHead className="w-32">{t("Started")}</TableHead>
                  <TableHead>{t("Command")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {procs === null && (
                  <TableRow>
                    <TableCell colSpan={4} className="text-muted-foreground py-8 text-center text-sm">
                      {pBusy
                        ? t("Waiting for the target to answer (one beacon cycle, ~5s)…")
                        : t("Click Refresh to list the target's processes")}
                    </TableCell>
                  </TableRow>
                )}
                {(procs ?? []).map((p, i) => (
                  <TableRow key={`${p.pid}-${i}`}>
                    <TableCell className="font-mono text-xs">{p.user}</TableCell>
                    <TableCell className="font-mono text-xs">{p.pid}</TableCell>
                    <TableCell className="text-muted-foreground font-mono text-xs">{p.time}</TableCell>
                    <TableCell className="font-mono text-xs break-all">{p.cmd}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
