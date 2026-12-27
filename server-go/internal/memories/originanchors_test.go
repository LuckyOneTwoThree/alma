package memories

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/yetone/alma/server-go/internal/jsonx"
)

func anchorMemory(t *testing.T, id string, anchors []anchor) *sleepMemory {
	t.Helper()
	arr := make([]any, len(anchors))
	for i, a := range anchors {
		arr[i] = a.object()
	}
	meta := jsonx.NewObject()
	meta.Set("originAnchors", arr)
	return &sleepMemory{id: id, metadata: meta, createdAt: "2026-12-01T00:00:00.000Z"}
}

func manyAnchors(n int, tz string) []anchor {
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	out := make([]anchor, n)
	for i := range out {
		out[i] = anchor{
			messageID: fmt.Sprintf("m-%04d", i),
			sentAt:    base.Add(time.Duration(i) * time.Hour).Format("2006-01-02T15:04:05.000Z"),
			timeZone:  tz,
		}
	}
	return out
}

func TestBuildSynthesisMetadataCapsOriginAnchors(t *testing.T) {
	anchors := manyAnchors(300, "Asia/Shanghai")
	// Reverse the cluster order so the output order comes from sorting.
	m1 := anchorMemory(t, "a", anchors[:150])
	m2 := anchorMemory(t, "b", anchors[150:])
	meta, _, err := buildSynthesisMetadata([]*sleepMemory{m2, m1}, m1, "permanent")
	if err != nil {
		t.Fatal(err)
	}
	got := validatedMemoryAnchors(meta.Val("originAnchors"))
	if len(got) != maxOriginAnchors {
		t.Fatalf("kept %d anchors, want %d", len(got), maxOriginAnchors)
	}
	if got[0] != anchors[0] {
		t.Errorf("earliest anchor = %+v, want %+v", got[0], anchors[0])
	}
	recent := anchors[len(anchors)-(maxOriginAnchors-1):]
	for i, want := range recent {
		if got[i+1] != want {
			t.Errorf("recent anchor %d = %+v, want %+v", i, got[i+1], want)
		}
	}
	for i := 1; i < len(got); i++ {
		if got[i].sentAt < got[i-1].sentAt {
			t.Fatalf("anchors not sorted at %d: %s before %s", i, got[i-1].sentAt, got[i].sentAt)
		}
	}
}

func TestMemoryTemporalContextIsBounded(t *testing.T) {
	anchors := manyAnchors(400, "Asia/Shanghai")
	m := anchorMemory(t, "big", anchors)
	got := memoryTemporalContext(m)
	if len(got) > maxTemporalAnchorSummaryChars+200 {
		t.Fatalf("temporal context is %d chars: %s", len(got), got)
	}
	if !strings.Contains(got, anchors[0].sentAt) || !strings.Contains(got, anchors[len(anchors)-1].sentAt) {
		t.Errorf("missing first/last time: %s", got)
	}
	if !strings.Contains(got, "400 anchors") {
		t.Errorf("missing anchor count: %s", got)
	}
	if strings.Contains(got, `"messageId"`) {
		t.Errorf("renders raw anchor JSON: %s", got)
	}
	one := memoryTemporalContext(anchorMemory(t, "one", anchors[:1]))
	if !strings.Contains(one, anchors[0].sentAt) || !strings.Contains(one, "Asia/Shanghai") {
		t.Errorf("single anchor context: %s", one)
	}
	// Long zones fall back to a summary without them, still within the cap.
	long := manyAnchors(400, strings.Repeat("A", 100))
	summary := temporalAnchorSummary(long)
	if len(summary) > maxTemporalAnchorSummaryChars {
		t.Fatalf("summary is %d chars, cap %d", len(summary), maxTemporalAnchorSummaryChars)
	}
	if !strings.Contains(summary, long[0].sentAt) || !strings.Contains(summary, long[len(long)-1].sentAt) {
		t.Errorf("fallback summary lacks first/last time: %s", summary)
	}
	if strings.Contains(summary, "AAAA") {
		t.Errorf("fallback summary still carries long zones: %s", summary)
	}
}

func TestFormatMemoriesForContextBoundsTwentyMemories(t *testing.T) {
	anchors := manyAnchors(400, "Asia/Shanghai")
	results := make([]any, 20)
	for i := range results {
		m := anchorMemory(t, fmt.Sprintf("m%d", i), anchors)
		results[i] = obj(
			"id", m.id,
			"content", strings.Repeat("x", 100),
			"createdAt", "2026-12-01T00:00:00.000Z",
			"metadata", m.metadata,
		)
	}
	out, ok := formatMemoriesForContext(results)
	if !ok {
		t.Fatal("formatMemoriesForContext refused the results")
	}
	if len(out) > 16000 {
		t.Fatalf("20 memories formatted to %d chars", len(out))
	}
	if strings.Contains(out, `"messageId"`) {
		t.Fatal("formatted context renders raw anchor JSON")
	}
	if strings.Count(out, "400 anchors") != 20 {
		t.Fatalf("expected 20 bounded anchor summaries, got %d", strings.Count(out, "400 anchors"))
	}
}
