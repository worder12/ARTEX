package c2

import (
	"context"
	"time"

	"github.com/Autumn-27/artex/db"
)

// SessionWatchdog reaps stale sessions: every interval it sweeps active/
// sleeping sessions and marks dead any whose last heartbeat is older than
// sleep*(1+jitter%)*gracePct (floor: minGrace; interactive sleep=0 sessions
// get 2*minGrace). It also expires exec/shell tasks left 'sent' on dead
// sessions past their own timeout.
type SessionWatchdog struct {
	manager  *Manager
	logger   Logger
	interval time.Duration
	minGrace time.Duration
	gracePct float64
	stopCh   chan struct{}
}

// NewSessionWatchdog creates the watchdog bound to a manager.
func NewSessionWatchdog(m *Manager) *SessionWatchdog {
	return &SessionWatchdog{
		manager:  m,
		logger:   childLogger{"[watchdog]"},
		interval: 15 * time.Second,
		minGrace: 30 * time.Second,
		gracePct: 3.0,
		stopCh:   make(chan struct{}),
	}
}

// Run blocks until ctx cancels or Stop fires.
func (w *SessionWatchdog) Run(ctx context.Context) {
	t := time.NewTicker(w.interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-w.stopCh:
			return
		case <-t.C:
			w.tick()
		}
	}
}

// Stop halts the watchdog.
func (w *SessionWatchdog) Stop() {
	select {
	case <-w.stopCh:
	default:
		close(w.stopCh)
	}
}

func (w *SessionWatchdog) tick() {
	now := time.Now()
	for _, status := range []string{string(SessionActive), string(SessionSleeping)} {
		sessions, err := w.manager.DB().ListC2Sessions(db.ListC2SessionsFilter{Status: status})
		if err != nil {
			w.logger.Warnf("list sessions failed: %v", err)
			continue
		}
		for _, s := range sessions {
			if w.isStale(s.LastCheckIn, s.FirstSeenAt, s.SleepSeconds, s.JitterPercent, now) {
				if err := w.manager.MarkSessionDead(s.ID); err != nil {
					w.logger.Warnf("mark session dead failed (%s): %v", s.ID, err)
				}
			}
		}
	}
	sessions, err := w.manager.DB().ListC2Sessions(db.ListC2SessionsFilter{Status: string(SessionDead)})
	if err != nil {
		w.logger.Warnf("dead-session query failed: %v", err)
		return
	}
	for _, session := range sessions {
		w.expireOfflineTasks(session.ID, now)
	}
}

// expireOfflineTasks fails exec/shell tasks still 'sent' on a dead session
// once their own timeout + minGrace elapsed. Whether the remote process died
// is unknowable — the error text says so.
func (w *SessionWatchdog) expireOfflineTasks(sessionID string, now time.Time) {
	tasks, err := w.manager.DB().ListC2Tasks(db.ListC2TasksFilter{SessionID: sessionID, Status: string(TaskSent)})
	if err != nil {
		w.logger.Warnf("offline task query failed: %v", err)
		return
	}
	for _, task := range tasks {
		if task.TaskType != string(TaskTypeExec) && task.TaskType != string(TaskTypeShell) {
			continue
		}
		if task.SentAt == nil {
			continue
		}
		seconds := 60.0
		if value, ok := task.Payload["timeout_seconds"].(float64); ok && value > 0 {
			seconds = value
		}
		// absurd deadlines stay unexpired rather than wrapping a duration
		if seconds > float64((1<<63-1)/int64(time.Second)) {
			continue
		}
		if now.Sub(*task.SentAt) <= time.Duration(seconds)*time.Second+w.minGrace {
			continue
		}
		status := string(TaskFailed)
		errText := "session offline and task result past its deadline; remote process state unconfirmed"
		expected := task.Status
		if _, err := w.manager.DB().UpdateC2Task(task.ID, db.C2TaskUpdate{
			ExpectedStatus: &expected,
			Status:         &status,
			Error:          &errText,
			CompletedAt:    &now,
		}); err != nil {
			w.logger.Warnf("expire offline task failed (%s): %v", task.ID, err)
			continue
		}
		w.manager.publishEvent("warn", "task", sessionID, task.ID, errText, nil)
	}
}

// isStale is the heartbeat predicate, pure so it stays testable.
func (w *SessionWatchdog) isStale(last, firstSeen time.Time, sleep, jitter int, now time.Time) bool {
	if last.IsZero() {
		last = firstSeen
	}
	if sleep <= 0 {
		// interactive (tcp reverse): flat 2*minGrace window
		return now.Sub(last) > w.minGrace*2
	}
	if jitter < 0 {
		jitter = 0
	}
	if jitter > 100 {
		jitter = 100
	}
	expected := time.Duration(float64(sleep)*(1+float64(jitter)/100.0)*w.gracePct) * time.Second
	if expected < w.minGrace {
		expected = w.minGrace
	}
	return now.Sub(last) > expected
}
