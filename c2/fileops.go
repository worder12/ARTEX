package c2

import (
	"strconv"
	"strings"
)

// Structured results for the operator-facing session endpoints. Pure parsing —
// no I/O — so it stays trivially testable.

// DirEntry is one row of a TaskTypeListDir result.
type DirEntry struct {
	Name  string `json:"name"`
	IsDir bool   `json:"dir"`
	Size  int64  `json:"size"`
	Mtime int64  `json:"mtime"` // unix seconds
}

// ProcessRow is one parsed `ps` line.
type ProcessRow struct {
	User string `json:"user"`
	PID  int    `json:"pid"`
	PPID int    `json:"ppid"`
	Time string `json:"time,omitempty"` // STIME / START column
	Cmd  string `json:"cmd"`
}

// ParseFindEntries parses the find -printf '%y|%s|%T@|%f\n' output of a
// TaskTypeListDir task. The first line find prints is the start directory
// itself — skipped. Lines that don't match the format (the ls -la fallback)
// are skipped; callers wanting the raw text keep task.ResultText.
func ParseFindEntries(out string) []DirEntry {
	var entries []DirEntry
	for i, line := range strings.Split(out, "\n") {
		if i == 0 {
			continue // the start point itself
		}
		line = strings.TrimRight(line, "\r")
		if line == "" {
			continue
		}
		parts := strings.SplitN(line, "|", 4)
		if len(parts) != 4 || len(parts[0]) != 1 {
			continue
		}
		size, _ := strconv.ParseInt(parts[1], 10, 64)
		mtime := int64(0)
		if f, err := strconv.ParseFloat(parts[2], 64); err == nil {
			mtime = int64(f)
		}
		entries = append(entries, DirEntry{
			Name:  parts[3],
			IsDir: parts[0] == "d",
			Size:  size,
			Mtime: mtime,
		})
	}
	return entries
}

// ParseProcessList parses `ps -ef` (8 columns) or `ps aux` (11 columns) output
// into rows. The header line is skipped; unparseable lines fall back to a row
// carrying the raw line as Cmd.
func ParseProcessList(out string) []ProcessRow {
	var rows []ProcessRow
	aux := false
	for i, line := range strings.Split(out, "\n") {
		line = strings.TrimRight(line, "\r")
		if line == "" {
			continue
		}
		f := strings.Fields(line)
		if i == 0 || strings.Contains(line, "PID") {
			aux = strings.Contains(line, "%CPU") || strings.Contains(line, "RSS")
			continue // header
		}
		if !aux && len(f) >= 8 {
			// UID PID PPID C STIME TTY TIME CMD...
			pid, _ := strconv.Atoi(f[1])
			ppid, _ := strconv.Atoi(f[2])
			rows = append(rows, ProcessRow{User: f[0], PID: pid, PPID: ppid, Time: f[4], Cmd: strings.Join(f[7:], " ")})
			continue
		}
		if aux && len(f) >= 11 {
			// USER PID %CPU %MEM VSZ RSS TTY STAT START TIME COMMAND...
			pid, _ := strconv.Atoi(f[1])
			rows = append(rows, ProcessRow{User: f[0], PID: pid, Time: f[8], Cmd: strings.Join(f[10:], " ")})
			continue
		}
		rows = append(rows, ProcessRow{Cmd: line})
	}
	return rows
}
