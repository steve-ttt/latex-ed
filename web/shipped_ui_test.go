package web

import (
	"bytes"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// TestShippedUIIsTheHandWrittenWorkbench fails if the embedded UI is swapped
// for the abandoned Vite/React app, or if that app is put back beside it.
// web/dist is the source that go:embed ships. A Vite build with outDir "dist"
// and emptyOutDir deletes it. Commit ed8bf64 moved the UI here; commit c24385a
// still patched the same feature into web/src, which nothing embeds.
func TestShippedUIIsTheHandWrittenWorkbench(t *testing.T) {
	assets, err := GetAssetsFS()
	if err != nil {
		t.Fatal(err)
	}
	index, err := fs.ReadFile(assets, "index.html")
	if err != nil {
		t.Fatal(err)
	}
	html := string(index)
	if !strings.Contains(html, `src="editor-core.js"`) || !strings.Contains(html, `src="app.js"`) {
		t.Errorf("embedded web/dist/index.html must load editor-core.js and app.js. Do not replace web/dist with a Vite build. Got:\n%s", html)
	}
	if strings.Contains(html, "/src/main.tsx") {
		t.Errorf("embedded index.html is the abandoned Vite entry (it loads /src/main.tsx). Edit web/dist; it is embedded as-is.")
	}

	if _, err := os.Stat("src/App.tsx"); err == nil {
		t.Errorf("web/src/App.tsx is a second editor that is not embedded. Edit web/dist only; features added under web/src never reach the binary.")
	}

	if body, err := os.ReadFile("package.json"); err == nil && bytes.Contains(body, []byte("vite")) {
		t.Errorf("web/package.json runs Vite. `npm run build` empties web/dist, which is the UI embedded into the binary. There is no frontend build step.")
	}

	matches, err := filepath.Glob("vite.config.*")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range matches {
		body, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(body, []byte("dist")) {
			t.Errorf("%s writes to web/dist. That directory is source, not a build output; emptyOutDir would delete the shipped editor.", name)
		}
	}
}

// TestEditorCoreNodeSuiteActuallyRuns fails when the editor tests crash while
// loading, which go test otherwise never sees. Removing web/package.json
// (it had "type": "module") made Node treat web/dist/editor-core.js as
// CommonJS. The file then set module.exports and not globalThis.EditorCore,
// and test/editor-core.test.mjs threw before its tests were registered.
// node --test exits non-zero for that, but a Go-only run stays green.
func TestEditorCoreNodeSuiteActuallyRuns(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Fatal("node is required so the editor tests actually load")
	}
	cmd := exec.Command(node, "--test", "--test-reporter=tap", "test/editor-core.test.mjs")
	cmd.Dir = ".."
	out, err := cmd.CombinedOutput()
	if !bytes.Contains(out, []byte("LineHeightCache - returns empty array for empty lines")) {
		t.Fatalf("editor-core tests did not run (a load error used to report one crashed file and zero cases):\n%s", out)
	}
	if err != nil || !bytes.Contains(out, []byte("\n# fail 0\n")) {
		t.Fatalf("editor-core node tests failed:\n%s", out)
	}
}
