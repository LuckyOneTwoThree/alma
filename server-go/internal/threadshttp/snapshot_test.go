package threadshttp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/yetone/alma/server-go/internal/snapshots"
)

func TestServeSnapshot(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "a.txt"), []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}
	body := `{"workspacePath":` + strconv.Quote(root) + `,"message":"before"}`
	req := httptest.NewRequest(http.MethodPost, SnapshotPath, strings.NewReader(body))
	rec := httptest.NewRecorder()
	ServeSnapshot(rec, req)
	if rec.Code != 200 {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Snapshot *struct {
			ID string `json:"id"`
		} `json:"snapshot"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Error != "" || out.Snapshot == nil || out.Snapshot.ID == "" {
		t.Fatalf("response %s", rec.Body.String())
	}
}

func TestServeSnapshotFallbackBody(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, SnapshotPath, strings.NewReader(`{}`))
	rec := httptest.NewRecorder()
	ServeSnapshot(rec, req)
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out["fallback"] != "body" {
		t.Fatalf("response %s", rec.Body.String())
	}
}

func TestServeSnapshotTimeout(t *testing.T) {
	oldTimeout, oldCreate := snapshotTimeout, snapshotCreate
	snapshotTimeout = 20 * time.Millisecond
	snapshotCreate = func(ctx context.Context, root, message string) (*snapshots.Snapshot, error) {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	t.Cleanup(func() { snapshotTimeout, snapshotCreate = oldTimeout, oldCreate })

	req := httptest.NewRequest(http.MethodPost, SnapshotPath, strings.NewReader(`{"workspacePath":"/w","message":"m"}`))
	rec := httptest.NewRecorder()
	ServeSnapshot(rec, req)
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out["error"] != "snapshot timed out after 20ms" {
		t.Fatalf("response %s", rec.Body.String())
	}
}
