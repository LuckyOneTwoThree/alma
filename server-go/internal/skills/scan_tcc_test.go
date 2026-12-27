package skills

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/yetone/alma/server-go/internal/jsonx"
)

func skillNames(l []*jsonx.Object) string {
	var out []string
	for _, o := range l {
		out = append(out, o.Val("name").(string))
	}
	return strings.Join(out, ",")
}

func TestScanDirSkipsTccSymlinksInDaemon(t *testing.T) {
	home := t.TempDir()
	root := filepath.Join(home, ".claude", "skills")
	write(t, root, "plain", md("plain", "plain", "", "x"))
	write(t, filepath.Join(home, "Documents"), "tcc-skill", md("tcc-skill", "tcc", "", "x"))
	write(t, filepath.Join(home, "other"), "safe-skill", md("safe-skill", "safe", "", "x"))

	chainMid := filepath.Join(home, ".config", "tool", "skills")
	if err := os.MkdirAll(chainMid, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(home, "Documents", "tcc-skill"), filepath.Join(chainMid, "chain")); err != nil {
		t.Skip("no symlinks:", err)
	}
	if err := os.Symlink(filepath.Join(chainMid, "chain"), filepath.Join(root, "chain-link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(home, "Documents", "tcc-skill"), filepath.Join(root, "tcc-link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(home, "other", "safe-skill"), filepath.Join(root, "safe-link")); err != nil {
		t.Fatal(err)
	}
	mdDir := filepath.Join(root, "md-link")
	if err := os.MkdirAll(mdDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(home, "Documents", "tcc-skill", "SKILL.md"), filepath.Join(mdDir, "SKILL.md")); err != nil {
		t.Fatal(err)
	}

	g := newScanGuard(home)
	if got, want := skillNames(scanDirGuarded(root, "claude-code", g)), "plain,safe-skill"; got != want {
		t.Fatalf("guarded scan = %s, want %s", got, want)
	}
	if got := len(scanDirGuarded(root, "claude-code", scanGuard{})); got != 5 {
		t.Fatalf("unguarded scan = %d skills, want 5", got)
	}

	// A skills root that itself resolves into Documents is skipped too.
	proj := filepath.Join(home, "Documents", "ws", ".claude", "skills")
	write(t, filepath.Join(home, "Documents", "ws", ".claude", "skills"), "proj", md("proj", "proj", "", "x"))
	if got := scanDirGuarded(proj, "project", g); len(got) != 0 {
		t.Fatalf("guarded project scan = %v, want none", skillNames(got))
	}
	if got := scanDirGuarded(proj, "project", scanGuard{}); len(got) != 1 {
		t.Fatalf("unguarded project scan = %v, want 1", skillNames(got))
	}
}

func TestScanGuardTccPaths(t *testing.T) {
	g := scanGuard{skipTCC: true, home: "/Users/alice"}
	for _, p := range []string{
		"/Users/alice/Documents",
		"/Users/alice/Documents/x",
		"/Users/alice/Desktop",
		"/Users/alice/Downloads/a",
		"/Users/alice/Library/Mobile Documents/com~apple~CloudDocs",
		"/Users/alice/Library/CloudStorage/GoogleDrive",
	} {
		if !g.isTCCProtected(p) {
			t.Errorf("%s should be TCC-protected", p)
		}
	}
	for _, p := range []string{
		"/Users/alice/Documents2",
		"/Users/alice/Desktop/x/../..",
		"/Users/alice/Library/Application Support",
	} {
		if g.isTCCProtected(p) {
			t.Errorf("%s should not be TCC-protected", p)
		}
	}
	if (scanGuard{home: "/Users/alice"}).isTCCProtected("/Users/alice/Documents") {
		t.Error("zero guard must not skip anything")
	}
}

func TestServiceDaemonSkipsTccSymlinks(t *testing.T) {
	e := setup(t)
	old := goos
	goos = "darwin"
	t.Cleanup(func() { goos = old })
	t.Setenv("ALMA_SKILLS_ALLOW_TCC", "")

	write(t, e.personal(), "plain", md("plain", "plain", "", "x"))
	write(t, filepath.Join(e.home, "Documents"), "tcc-skill", md("tcc-skill", "tcc", "", "x"))
	if err := os.Symlink(filepath.Join(e.home, "Documents", "tcc-skill"), filepath.Join(e.personal(), "tcc-link")); err != nil {
		t.Skip("no symlinks:", err)
	}

	e.svc.Daemon = true
	if got, want := strings.Join(names(t, refresh(t, e, `{}`)), ","), "plain:personal"; got != want {
		t.Fatalf("daemon scan = %s, want %s", got, want)
	}

	t.Setenv("ALMA_SKILLS_ALLOW_TCC", "1")
	if got, want := strings.Join(names(t, refresh(t, e, `{}`)), ","), "plain:personal,tcc-skill:personal"; got != want {
		t.Fatalf("ALMA_SKILLS_ALLOW_TCC scan = %s, want %s", got, want)
	}

	t.Setenv("ALMA_SKILLS_ALLOW_TCC", "")
	e.svc.Daemon = false
	if got, want := strings.Join(names(t, refresh(t, e, `{}`)), ","), "plain:personal,tcc-skill:personal"; got != want {
		t.Fatalf("non-daemon scan = %s, want %s", got, want)
	}
}
